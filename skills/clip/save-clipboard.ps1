# Saves the image currently on the Windows clipboard to a PNG and prints its path.
# Output is one line per result:
#   IMAGE <path>   - a clipboard bitmap saved to PNG, or a copied image file
#   FILE <path>    - a copied non-image file
#   TEXT           - clipboard holds only text (printed on the following lines)
#   EMPTY          - nothing usable on the clipboard
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$dir = Join-Path $env:TEMP 'claude-clipboard'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
# Keep the folder from growing: drop captures older than 7 days
Get-ChildItem -Path $dir -Filter 'clip-*.png' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-7) } |
    Remove-Item -Force -ErrorAction SilentlyContinue

$img = [System.Windows.Forms.Clipboard]::GetImage()
if ($img) {
    $path = Join-Path $dir ("clip-{0}.png" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $img.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $img.Dispose()
    "IMAGE $path"
    exit 0
}

if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
    foreach ($f in [System.Windows.Forms.Clipboard]::GetFileDropList()) {
        if ($f -match '\.(png|jpe?g|gif|bmp|webp)$') { "IMAGE $f" } else { "FILE $f" }
    }
    exit 0
}

if ([System.Windows.Forms.Clipboard]::ContainsText()) {
    'TEXT'
    [System.Windows.Forms.Clipboard]::GetText()
    exit 0
}

'EMPTY'
exit 1
