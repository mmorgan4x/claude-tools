# Full-screen screenshot of this laptop (all monitors) to a PNG, for Claude to read.
# Read-only: nothing is sent to any app or website. Usage: powershell -File shot.ps1 [-Path out.png]
param([string]$Path = "$env:TEMP\claude-screen.png")
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
$Path
