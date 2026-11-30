# HYDRA (Agent T) - second half of the thumbnail pipeline: takes the raw frames of thumbnail_render.py
# (design/thumbnails/_render/hydra_<shot>_master.png 1920x1080, hydra_<shot>_cover.png 1260x1000), adds a soft vignette,
# sets the title ("HYDRA" / "CURSE OF REGROWTH", pale gold serif capitals, like the title screen) and writes
#   hydra_<shot>_1920x1080.png   hydra_<shot>_1280x720.jpg   hydra_<shot>_630x500.jpg            (no text)
#   hydra_<shot>_title_1920x1080.png  hydra_<shot>_title_1280x720.jpg  hydra_<shot>_title_630x500.jpg
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File modeling\scripts\thumbnail_title.ps1 [-Shots hero,threeq,gate] [-Dir <folder>]
param(
  [string]$Dir = (Join-Path $PSScriptRoot '..\..\design\thumbnails'),
  [string]$Shots = 'hero,threeq,gate',
  [string]$FontName = 'Palatino Linotype'
)
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

# Title placement per frame: cx = centre of the block, top = top of the "HYDRA" capitals (both 0..1 of the frame),
# size = height of the "HYDRA" capitals as a fraction of the frame height. Never over a head.
$Layout = @{
  hero   = @{ master = @{ cx = 0.50; top = 0.765; size = 0.100 }; cover = @{ cx = 0.50; top = 0.780; size = 0.095 } }
  threeq = @{ master = @{ cx = 0.765; top = 0.655; size = 0.105 }; cover = @{ cx = 0.50; top = 0.795; size = 0.090 } }
  gate   = @{ master = @{ cx = 0.50; top = 0.775; size = 0.100 }; cover = @{ cx = 0.50; top = 0.775; size = 0.095 } }
}

function New-Argb([int]$a, [int]$r, [int]$g, [int]$b) { [System.Drawing.Color]::FromArgb($a, $r, $g, $b) }

function Read-Frame([string]$path) {
  $src = [System.Drawing.Image]::FromFile($path)
  $bmp = New-Object System.Drawing.Bitmap($src.Width, $src.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.DrawImage($src, 0, 0, $src.Width, $src.Height)
  $g.Dispose(); $src.Dispose()
  return $bmp
}

function New-Gfx($bmp) {
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.PixelOffsetMode = 'HighQuality'
  $g.CompositingQuality = 'HighQuality'
  return $g
}

# Soft dark ellipse: from $inner (centre colour) to $outer (rim colour); $focus = part of the radius that stays $inner.
function Add-Ellipse($g, [single]$x, [single]$y, [single]$w, [single]$h, $inner, $outer, [single]$focus) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddEllipse($x, $y, $w, $h)
  $b = New-Object System.Drawing.Drawing2D.PathGradientBrush($p)
  $b.CenterColor = $inner
  $b.SurroundColors = [System.Drawing.Color[]]@($outer)
  $b.FocusScales = New-Object System.Drawing.PointF($focus, $focus)
  $g.FillPath($b, $p)
  $b.Dispose(); $p.Dispose()
}

function Add-Vignette($bmp) {
  $g = New-Gfx $bmp
  $w = $bmp.Width; $h = $bmp.Height
  Add-Ellipse $g (-0.27 * $w) (-0.27 * $h) (1.54 * $w) (1.54 * $h) (New-Argb 0 2 4 10) (New-Argb 150 2 4 10) 0.56
  $g.Dispose()
}

# One line of capitals with letter spacing, as a path whose glyph box starts at (0, 0).
function New-SpacedPath($g, [string]$text, $family, [single]$em, [single]$tracking) {
  $fmt = [System.Drawing.StringFormat]::GenericTypographic.Clone()
  $fmt.FormatFlags = $fmt.FormatFlags -bor [System.Drawing.StringFormatFlags]::MeasureTrailingSpaces
  $font = New-Object System.Drawing.Font($family, $em, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  [single]$x = 0
  foreach ($ch in $text.ToCharArray()) {
    $s = [string]$ch
    $adv = $g.MeasureString($s, $font, [System.Drawing.PointF]::Empty, $fmt).Width
    if ($s -ne ' ') { $path.AddString($s, $family, [int][System.Drawing.FontStyle]::Regular, $em, (New-Object System.Drawing.PointF($x, 0)), $fmt) }
    $x += $adv + $tracking
  }
  $font.Dispose()
  $bd = $path.GetBounds()
  $m = New-Object System.Drawing.Drawing2D.Matrix
  $m.Translate(-$bd.X, -$bd.Y)
  $path.Transform($m)
  $m.Dispose()
  return $path
}

function Move-Path($path, [single]$dx, [single]$dy) {
  $m = New-Object System.Drawing.Drawing2D.Matrix
  $m.Translate($dx, $dy)
  $path.Transform($m)
  $m.Dispose()
}

function Add-Title($bmp, $lay) {
  $g = New-Gfx $bmp
  $w = $bmp.Width; $h = $bmp.Height
  $family = New-Object System.Drawing.FontFamily($FontName)
  [single]$cap = $lay.size * $h           # height of the HYDRA capitals
  [single]$cx = $lay.cx * $w
  [single]$top = $lay.top * $h

  # size the big line by its real glyph height
  $probe = New-SpacedPath $g 'HYDRA' $family 200 0
  [single]$em = 200 * $cap / $probe.GetBounds().Height
  $probe.Dispose()
  $big = New-SpacedPath $g 'HYDRA' $family $em ($em * 0.13)
  $bb = $big.GetBounds()
  [single]$subEm = $em * 0.205
  $sub = New-SpacedPath $g 'CURSE OF REGROWTH' $family $subEm ($subEm * 0.42)
  $sb = $sub.GetBounds()
  # keep the small line no wider than the big one
  if ($sb.Width -gt $bb.Width * 1.02) {
    $sub.Dispose()
    $subEm = $subEm * ($bb.Width * 1.02 / $sb.Width)
    $sub = New-SpacedPath $g 'CURSE OF REGROWTH' $family $subEm ($subEm * 0.42)
    $sb = $sub.GetBounds()
  }
  [single]$gap = $cap * 0.30
  [single]$ruleGap = $cap * 0.26
  [single]$blockH = $bb.Height + $gap + $sb.Height + $ruleGap
  [single]$blockW = [Math]::Max($bb.Width, $sb.Width)

  # a soft dark bed so the letters hold on any frame
  Add-Ellipse $g ($cx - $blockW * 0.95) ($top - $blockH * 0.75) ($blockW * 1.9) ($blockH * 2.5) (New-Argb 190 3 5 12) (New-Argb 0 3 5 12) 0.34

  Move-Path $big ($cx - $bb.Width / 2) $top
  Move-Path $sub ($cx - $sb.Width / 2) ($top + $bb.Height + $gap)

  foreach ($pw in @(0.11, 0.06, 0.03)) {   # soft dark edge
    $pen = New-Object System.Drawing.Pen((New-Argb 46 0 0 0), [single]($cap * $pw))
    $pen.LineJoin = 'Round'
    $g.DrawPath($pen, $big)
    $pen.Dispose()
  }
  $rect = New-Object System.Drawing.RectangleF(($cx - $bb.Width / 2 - 2), ($top - 2), ($bb.Width + 4), ($bb.Height + 4))
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, (New-Argb 255 250 242 220), (New-Argb 255 226 196 132), [single]90)
  $g.FillPath($grad, $big)
  $grad.Dispose()

  $pen = New-Object System.Drawing.Pen((New-Argb 70 0 0 0), [single]($subEm * 0.16))
  $pen.LineJoin = 'Round'
  $g.DrawPath($pen, $sub)
  $pen.Dispose()
  $gold = New-Object System.Drawing.SolidBrush((New-Argb 255 232 198 124))
  $g.FillPath($gold, $sub)

  # thin rule with a diamond, as under the title in the game
  [single]$ry = $top + $bb.Height + $gap + $sb.Height + $ruleGap
  [single]$half = $bb.Width * 0.50
  [single]$d = [Math]::Max(3, $cap * 0.045)
  $rp = New-Object System.Drawing.Pen((New-Argb 190 222 190 122), [single][Math]::Max(1, $h / 540))
  $g.DrawLine($rp, ($cx - $half), $ry, ($cx - $d * 2.4), $ry)
  $g.DrawLine($rp, ($cx + $d * 2.4), $ry, ($cx + $half), $ry)
  $rp.Dispose()
  $pts = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF($cx, ($ry - $d))), (New-Object System.Drawing.PointF(($cx + $d), $ry)),
    (New-Object System.Drawing.PointF($cx, ($ry + $d))), (New-Object System.Drawing.PointF(($cx - $d), $ry)))
  $g.FillPolygon($gold, $pts)
  $gold.Dispose(); $big.Dispose(); $sub.Dispose(); $family.Dispose(); $g.Dispose()
}

function Resize-Frame($bmp, [int]$w, [int]$h) {
  if ($bmp.Width -eq $w -and $bmp.Height -eq $h) { return $bmp.Clone() }
  $out = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = New-Gfx $out
  $ia = New-Object System.Drawing.Imaging.ImageAttributes
  $ia.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)   # no dark fringe on the border
  $g.DrawImage($bmp, (New-Object System.Drawing.Rectangle(0, 0, $w, $h)), 0, 0, $bmp.Width, $bmp.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
  $ia.Dispose(); $g.Dispose()
  return $out
}

$jpgCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
function Save-Jpg($bmp, [int]$w, [int]$h, [string]$path) {
  $r = Resize-Frame $bmp $w $h
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]91)
  $r.Save($path, $jpgCodec, $ep)
  $r.Dispose()
}
function Save-Png($bmp, [int]$w, [int]$h, [string]$path) {
  $r = Resize-Frame $bmp $w $h
  $r.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $r.Dispose()
}

$Dir = (Resolve-Path $Dir).Path
foreach ($shot in $Shots.Split(',')) {
  $lay = $Layout[$shot]
  $master = Join-Path $Dir "_render\hydra_${shot}_master.png"
  $cover = Join-Path $Dir "_render\hydra_${shot}_cover.png"
  if (Test-Path $master) {
    $bmp = Read-Frame $master
    Add-Vignette $bmp
    Save-Png $bmp 1920 1080 (Join-Path $Dir "hydra_${shot}_1920x1080.png")
    Save-Jpg $bmp 1280 720 (Join-Path $Dir "hydra_${shot}_1280x720.jpg")
    Add-Title $bmp $lay.master
    Save-Png $bmp 1920 1080 (Join-Path $Dir "hydra_${shot}_title_1920x1080.png")
    Save-Jpg $bmp 1280 720 (Join-Path $Dir "hydra_${shot}_title_1280x720.jpg")
    $bmp.Dispose()
  }
  if (Test-Path $cover) {
    $bmp = Read-Frame $cover
    Add-Vignette $bmp
    Save-Jpg $bmp 630 500 (Join-Path $Dir "hydra_${shot}_630x500.jpg")
    Add-Title $bmp $lay.cover
    Save-Jpg $bmp 630 500 (Join-Path $Dir "hydra_${shot}_title_630x500.jpg")
    $bmp.Dispose()
  }
  Write-Output "titled $shot"
}
