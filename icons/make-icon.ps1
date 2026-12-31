# Erzeugt icons\icon.ico (16/24/32/48/64 als Bitmap, 256 als PNG) - nur mit Windows-Bordmitteln.
# Aufruf:  powershell -ExecutionPolicy Bypass -File app\icons\make-icon.ps1
Add-Type -AssemblyName System.Drawing

function New-IconBitmap([int]$s) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.PixelOffsetMode = 'HighQuality'
    $g.Clear([System.Drawing.Color]::Transparent)
    $u = $s / 64.0
    # Hintergrund: abgerundetes Quadrat
    $r = 14 * $u; $d = 2 * $r; $m = 2 * $u; $w = $s - 2 * $m
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($m, $m, $d, $d, 180, 90)
    $path.AddArc($m + $w - $d, $m, $d, $d, 270, 90)
    $path.AddArc($m + $w - $d, $m + $w - $d, $d, $d, 0, 90)
    $path.AddArc($m, $m + $w - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $rect = New-Object System.Drawing.RectangleF(0, 0, $s, $s)
    $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect,
        [System.Drawing.Color]::FromArgb(255, 34, 38, 46), [System.Drawing.Color]::FromArgb(255, 13, 14, 17), 90.0)
    $g.FillPath($bg, $path)
    # Zwei Pfeile (zwei Durchgaenge)
    $c1 = [System.Drawing.Color]::FromArgb(255, 182, 240, 92)
    $c2 = [System.Drawing.Color]::FromArgb(255, 86, 200, 120)
    $fg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, $c1, $c2, 90.0)
    foreach ($x in 13, 31) {
        $pts = @(
            (New-Object System.Drawing.PointF(($x * $u), (17 * $u))),
            (New-Object System.Drawing.PointF((($x + 8) * $u), (17 * $u))),
            (New-Object System.Drawing.PointF((($x + 21) * $u), (32 * $u))),
            (New-Object System.Drawing.PointF((($x + 8) * $u), (47 * $u))),
            (New-Object System.Drawing.PointF(($x * $u), (47 * $u))),
            (New-Object System.Drawing.PointF((($x + 13) * $u), (32 * $u)))
        )
        $g.FillPolygon($fg, [System.Drawing.PointF[]]$pts)
    }
    $g.Dispose()
    return $bmp
}

function Get-DibBytes($bmp) {
    $s = $bmp.Width
    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    $bw.Write([int]40); $bw.Write([int]$s); $bw.Write([int]($s * 2)); $bw.Write([int16]1); $bw.Write([int16]32)
    $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
    for ($y = $s - 1; $y -ge 0; $y--) {
        for ($x = 0; $x -lt $s; $x++) {
            $p = $bmp.GetPixel($x, $y)
            $bw.Write([byte]$p.B); $bw.Write([byte]$p.G); $bw.Write([byte]$p.R); $bw.Write([byte]$p.A)
        }
    }
    $row = [int]([math]::Ceiling($s / 32.0) * 4)      # AND-Maske, alles 0 (Alpha regelt die Deckkraft)
    $bw.Write((New-Object byte[] ($row * $s)))
    $bw.Flush()
    return , $ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 256
$blobs = @()
foreach ($s in $sizes) {
    $bmp = New-IconBitmap $s
    if ($s -eq 256) {
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $blobs += , $ms.ToArray()
        $bmp.Save((Join-Path $PSScriptRoot 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    } else {
        $blobs += , (Get-DibBytes $bmp)
    }
    $bmp.Dispose()
}
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter($out)
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]
    $w.Write([byte]($s % 256)); $w.Write([byte]($s % 256)); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([int16]1); $w.Write([int16]32); $w.Write([int]$blobs[$i].Length); $w.Write([int]$offset)
    $offset += $blobs[$i].Length
}
foreach ($b in $blobs) { $w.Write($b) }
$w.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $PSScriptRoot 'icon.ico'), $out.ToArray())
"icon.ico geschrieben ($($out.Length) Bytes)"
