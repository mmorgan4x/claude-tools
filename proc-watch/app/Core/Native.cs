using System.Runtime.InteropServices;
using System.Text;

namespace ClaudeTaskManager.Core;

/// <summary>Win32 calls: job objects, Toolhelp process snapshot, per-process times/memory, system CPU/memory.</summary>
internal static class Native
{
    public const uint PROCESS_TERMINATE = 0x0001, PROCESS_SET_QUOTA = 0x0100, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern nint CreateJobObject(nint attrs, string? name);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(nint job, nint proc);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern nint OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(nint h);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateProcess(nint h, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(nint job, int cls, nint info, int len, out int ret);
    [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetProcessTimes(nint h, out long create, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageName(nint h, int flags, StringBuilder name, ref int size);
    [DllImport("psapi.dll", SetLastError = true)] static extern bool GetProcessMemoryInfo(nint h, out PROCESS_MEMORY_COUNTERS_EX2 counters, int cb);
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);
    [DllImport("kernel32.dll", SetLastError = true)] static extern nint CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(nint snap, ref PROCESSENTRY32W e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(nint snap, ref PROCESSENTRY32W e);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32W
    {
        public uint dwSize, cntUsage, th32ProcessID; public nint th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase; public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_MEMORY_COUNTERS_EX2
    {
        public uint cb, PageFaultCount; public nuint PeakWorkingSetSize, WorkingSetSize, QuotaPeakPagedPoolUsage, QuotaPagedPoolUsage,
            QuotaPeakNonPagedPoolUsage, QuotaNonPagedPoolUsage, PagefileUsage, PeakPagefileUsage, PrivateUsage, PrivateWorkingSetSize;
        public ulong SharedCommitUsage;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct MEMORYSTATUSEX { public uint dwLength, dwMemoryLoad; public ulong ullTotalPhys, ullAvailPhys, a, b, c, d, e; }

    /// <summary>All processes: pid, parent pid, image name without .exe. One syscall pass, no WMI.</summary>
    public static Dictionary<int, (int Parent, string Name)> Snapshot()
    {
        var map = new Dictionary<int, (int, string)>(512);
        nint snap = CreateToolhelp32Snapshot(2 /* TH32CS_SNAPPROCESS */, 0);
        if (snap == -1) return map;
        try
        {
            var e = new PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32W>() };
            for (bool ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e))
            {
                string n = e.szExeFile.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? e.szExeFile[..^4] : e.szExeFile;
                map[(int)e.th32ProcessID] = ((int)e.th32ParentProcessID, n);
            }
        }
        finally { CloseHandle(snap); }
        return map;
    }

    /// <summary>Creation FILETIME (UTC) and total CPU time in 100 ns units; null when the process can't be opened.</summary>
    public static (long Create, long Cpu)? Times(int pid)
    {
        nint h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == 0) return null;
        try { return GetProcessTimes(h, out long c, out _, out long k, out long u) ? (c, k + u) : null; }
        finally { CloseHandle(h); }
    }

    /// <summary>Private working set in bytes (Task Manager's "Memory" column) and image path.</summary>
    public static (long PrivateWs, string? Path) MemoryAndPath(int pid, bool wantPath)
    {
        nint h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == 0) return (0, null);
        try
        {
            long ws = GetProcessMemoryInfo(h, out var pmc, Marshal.SizeOf<PROCESS_MEMORY_COUNTERS_EX2>()) ? (long)pmc.PrivateWorkingSetSize : 0;
            string? path = null;
            if (wantPath) { var sb = new StringBuilder(1024); int size = sb.Capacity; if (QueryFullProcessImageName(h, 0, sb, ref size)) path = sb.ToString(); }
            return (ws, path);
        }
        finally { CloseHandle(h); }
    }

    public static bool Kill(int pid)
    {
        nint h = OpenProcess(PROCESS_TERMINATE, false, pid);
        if (h == 0) return false;
        try { return TerminateProcess(h, 1); } finally { CloseHandle(h); }
    }

    /// <summary>0 on success, else Win32 error. Needs PROCESS_SET_QUOTA | PROCESS_TERMINATE.</summary>
    public static int Assign(nint job, int pid)
    {
        nint h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == 0) return Marshal.GetLastWin32Error();
        try { return AssignProcessToJobObject(job, h) ? 0 : Marshal.GetLastWin32Error(); }
        finally { CloseHandle(h); }
    }

    /// <summary>Pids currently in the job (JobObjectBasicProcessIdList).</summary>
    public static int[] JobPids(nint job)
    {
        int size = 8 + nint.Size * 8192;
        nint buf = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, 3, buf, size, out _)) return [];
            int n = Marshal.ReadInt32(buf, 4);
            var r = new int[n];
            for (int i = 0; i < n; i++) r[i] = (int)Marshal.ReadIntPtr(buf, 8 + i * nint.Size);
            return r;
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    static long pIdle, pKernel, pUser;
    /// <summary>Whole-machine CPU % since the previous call (kernel time includes idle).</summary>
    public static double SystemCpu()
    {
        GetSystemTimes(out long i, out long k, out long u);
        long di = i - pIdle, dt = (k - pKernel) + (u - pUser);
        pIdle = i; pKernel = k; pUser = u;
        return dt <= 0 ? 0 : Math.Clamp(100.0 * (dt - di) / dt, 0, 100);
    }

    public static uint MemoryLoad()
    {
        var m = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        return GlobalMemoryStatusEx(ref m) ? m.dwMemoryLoad : 0;
    }

    // ---------------------------------------------------------------- icons
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEINFOW { public nint hIcon; public int iIcon; public uint attr; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string type; }
    [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool fIcon; public int x, y; public nint hbmMask, hbmColor; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int type, width, height, widthBytes; public ushort planes, bitsPixel; public nint bits; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public int size, width, height; public ushort planes, bitCount; public int compression, sizeImage, xppm, yppm, clrUsed, clrImportant; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern nint SHGetFileInfoW(string path, uint attr, ref SHFILEINFOW info, int cb, uint flags);
    [DllImport("user32.dll")] static extern bool GetIconInfo(nint icon, out ICONINFO info);
    [DllImport("user32.dll")] static extern bool DestroyIcon(nint icon);
    [DllImport("user32.dll")] static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32.dll")] static extern int GetObject(nint obj, int cb, out BITMAP bmp);
    [DllImport("gdi32.dll")] static extern int GetDIBits(nint dc, nint bmp, uint start, uint lines, byte[] bits, ref BITMAPINFOHEADER bi, uint usage);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint obj);

    /// <summary>The exe's 32px shell icon as premultiplied BGRA (WriteableBitmap format), or null.</summary>
    public static (int Size, byte[] Bgra)? ExeIconBgra(string path)
    {
        var fi = new SHFILEINFOW();
        if (SHGetFileInfoW(path, 0, ref fi, Marshal.SizeOf<SHFILEINFOW>(), 0x100 /* SHGFI_ICON, large */) == 0 || fi.hIcon == 0) return null;
        nint dc = GetDC(0);
        try
        {
            if (!GetIconInfo(fi.hIcon, out var ii)) return null;
            try
            {
                if (ii.hbmColor == 0 || GetObject(ii.hbmColor, Marshal.SizeOf<BITMAP>(), out var bm) == 0) return null;
                int w = bm.width, h = bm.height;
                byte[] Read(nint hbm)
                {
                    var bi = new BITMAPINFOHEADER { size = 40, width = w, height = -h, planes = 1, bitCount = 32 };
                    var buf = new byte[w * h * 4];
                    GetDIBits(dc, hbm, 0, (uint)h, buf, ref bi, 0);
                    return buf;
                }
                var px = Read(ii.hbmColor);
                bool hasAlpha = false;
                for (int i = 3; i < px.Length; i += 4) if (px[i] != 0) { hasAlpha = true; break; }
                if (!hasAlpha)   // old-style icon: transparency lives in the mask (white = transparent)
                {
                    var mask = Read(ii.hbmMask);
                    for (int i = 0; i < px.Length; i += 4) px[i + 3] = mask[i] == 0 ? (byte)255 : (byte)0;
                }
                for (int i = 0; i < px.Length; i += 4)
                {
                    int a = px[i + 3];
                    px[i] = (byte)(px[i] * a / 255); px[i + 1] = (byte)(px[i + 1] * a / 255); px[i + 2] = (byte)(px[i + 2] * a / 255);
                }
                return (w, px);
            }
            finally { if (ii.hbmColor != 0) DeleteObject(ii.hbmColor); if (ii.hbmMask != 0) DeleteObject(ii.hbmMask); }
        }
        finally { ReleaseDC(0, dc); DestroyIcon(fi.hIcon); }
    }
}
