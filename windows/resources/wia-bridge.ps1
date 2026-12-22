param([string]$Mode = 'list', [string]$Device = '', [int]$Dpi = 200, [int]$Gray = 0, [int]$Duplex = 0, [string]$Size = 'A4', [string]$OutDir = '', [int]$FullLength = 0, [string]$StopFile = '')
# Scans every sheet in the feeder through Windows WIA and prints PAGE<tab>path for each saved JPEG.
# Used by ScanJet Scanner.exe and the Card Identifier.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Say([string]$s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }
function Clean([string]$s) { return ($s -replace "[`t`r`n]", ' ') }
function HR($err) {
  $e = $err.Exception
  while ($e) {
    if ($e -is [Runtime.InteropServices.COMException]) { return $e.ErrorCode }
    if (-not $e.InnerException) { return $e.HResult }
    $e = $e.InnerException
  }
  return 0
}
function SetP($owner, [int]$id, $v) { try { $owner.Properties.Item("$id").Value = $v } catch {} }

# Other programs on this PC that are open and can hold the scanner.
function Holders() {
  $names = @()
  foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {
    if ($p.Id -eq $PID) { continue }
    if ($p.ProcessName -match '^(HPScan|HP.*Scan.*|ScanJet.*|WFS|wiaacmgr|NAPS2.*|Card Identifier.*)$') { $names += $p.ProcessName }
  }
  return @($names | Select-Object -Unique)
}
function BusyText() {
  $open = @(Holders)
  if ($open.Count) { return 'The scanner is busy. These are open and may be using it: ' + ($open -join ', ') + '. Close them and scan again. If it stays busy, turn the scanner off, wait 10 seconds and turn it on.' }
  return 'The scanner is busy and did not free up. Close any other scanning app (HP Scan, ScanJet Scanner, Card Identifier), then turn the scanner off, wait 10 seconds and turn it on.'
}
# Offline, communication error, or the Windows scanning service losing the device.
function IsDropped([int]$hr) { return @(-2145320955, -2145320950, -2147023174, -2147023170) -contains $hr }
function DroppedText([int]$pages) {
  $s = 'The scanner disconnected from Windows. '
  if ($pages) { $s = 'The scanner disconnected from Windows partway through, so this batch is not complete. Check which card was last, then scan the rest. ' }
  return $s + 'Turn it off, wait 10 seconds and turn it on. If it keeps happening, try another USB cable and a port directly on the PC (no hub).'
}
# A scan helper left behind by this app (closed or updated mid-scan) keeps the scanner locked. Only this copy's own helpers are ended.
function EndLeftovers() {
  try {
    $me = $PSCommandPath
    foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'")) {
      if ($p.ProcessId -ne $PID -and $p.CommandLine -and $p.CommandLine.Contains($me) -and $p.CommandLine -match '-Mode"?\s+"?scan') {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}

try {
  if ($Mode -eq 'scan') { EndLeftovers }
  $dm = New-Object -ComObject WIA.DeviceManager
  if ($Mode -eq 'list') {
    foreach ($d in $dm.DeviceInfos) {
      if ($d.Type -eq 1) { Say ("SCANNER`t" + $d.DeviceID + "`t" + (Clean $d.Properties.Item('Name').Value)) }
    }
    exit 0
  }

  # A scanner that just dropped off can take a moment to come back: look for about 15 seconds.
  $info = $null
  for ($look = 1; -not $info; $look++) {
    foreach ($d in $dm.DeviceInfos) { if ($d.DeviceID -eq $Device) { $info = $d } }
    if ($info) { break }
    if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { Say "DONE`t0"; exit 0 }
    if ($look -ge 6) { throw 'Windows cannot see the scanner. Turn it off, wait 10 seconds, turn it on, then press the refresh button next to its name. If it keeps vanishing, try another USB cable and a port directly on the PC (no hub).' }
    Start-Sleep -Seconds 3
    $dm = New-Object -ComObject WIA.DeviceManager
  }
  # Busy often clears by itself (the scanner waking up, or the last scan finishing): keep trying for about 15 seconds.
  $dev = $null
  for ($try = 1; -not $dev; $try++) {
    try { $dev = $info.Connect() } catch {
      if (IsDropped (HR $_)) { throw (DroppedText 0) }
      if ((HR $_) -ne -2145320954) { throw }
      if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { Say "DONE`t0"; exit 0 }
      if ($try -ge 6) { throw (BusyText) }
      Start-Sleep -Seconds 3
    }
  }
  if ($Duplex) { SetP $dev 3088 5 } else { SetP $dev 3088 1 }
  SetP $dev 3096 1
  $item = $dev.Items.Item(1)
  if ($Gray) { SetP $item 6146 2 } else { SetP $item 6146 1 }
  SetP $item 6147 $Dpi
  SetP $item 6148 $Dpi
  $sizes = @{ A4 = @(8.27, 11.69); Letter = @(8.5, 11.0); Legal = @(8.5, 14.0); A5 = @(5.83, 8.27) }
  if ($sizes.ContainsKey($Size)) {
    # fixed page size (not auto-detect) so the feeder keeps scanning past the end of short items like cards
    $code = 2; if ($Size -eq 'A4') { $code = 0 } elseif ($Size -eq 'Letter') { $code = 1 }
    if ($FullLength) { foreach ($o in @($dev, $item)) {
      SetP $o 3097 $code
      SetP $o 3098 ([int]($sizes[$Size][0] * 1000))
      SetP $o 3099 ([int]($sizes[$Size][1] * 1000))
    } }
    SetP $item 6149 0; SetP $item 6150 0
    SetP $item 6151 ([int]($sizes[$Size][0] * $Dpi))
    SetP $item 6152 ([int]($sizes[$Size][1] * $Dpi))
  }

  Add-Type -AssemblyName System.Drawing
  $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality, [long]90)

  $batch = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $n = 0
  $fmtIdx = 0
  # drivers differ: try default format, then BMP, then JPEG
  $fmts = @('', '{B96B3CAB-0728-11D3-9D7B-0000F81EF32E}', '{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}')
  $waits = 0
  for ($i = 1; $i -le 500; $i++) {
    if ($StopFile -and (Test-Path -LiteralPath $StopFile)) { break }
    try {
      $img = $null
      while ($true) {
        try {
          if ($fmtIdx -eq 0) { $img = $item.Transfer() } else { $img = $item.Transfer($fmts[$fmtIdx]) }
          break
        } catch {
          if ((HR $_) -eq -2145320949 -and $n -eq 0 -and $fmtIdx -lt 2) { $fmtIdx++ }
          elseif ((HR $_) -eq -2145320954 -and $n -eq 0 -and $waits -lt 5) { $waits++; Start-Sleep -Seconds 3 }
          else { throw }
        }
      }
    } catch {
      $hr = HR $_
      if ($hr -eq -2145320957) {
        if ($n -eq 0) { throw 'No paper in the feeder. Load your pages face down, top edge first, and try again.' }
        break
      }
      if (IsDropped $hr) { throw (DroppedText $n) }
      if ($n -gt 0 -and $hr -ne -2145320958) { break }
      if ($hr -eq -2145320958) { throw 'Paper jam. Clear it and scan the remaining pages.' }
      if ($hr -eq -2145320938) { throw 'The scanner cover is open.' }
      if ($hr -eq -2145320954) { throw (BusyText) }
      throw ('Scan failed: ' + $_.Exception.Message + ' (code 0x' + ('{0:X8}' -f $hr) + ')')
    }
    if ($null -eq $img) { break }
    $raw = Join-Path $OutDir ("$batch-$i-raw." + $img.FileExtension)
    $jpg = Join-Path $OutDir "$batch-$i.jpg"
    if (Test-Path $raw) { Remove-Item $raw -Force }
    $img.SaveFile($raw)
    $src = [Drawing.Image]::FromFile($raw)
    try {
      $bmp = New-Object Drawing.Bitmap $src.Width, $src.Height, ([Drawing.Imaging.PixelFormat]::Format24bppRgb)
      $g = [Drawing.Graphics]::FromImage($bmp)
      $g.Clear([Drawing.Color]::White)
      $g.DrawImage($src, 0, 0, $src.Width, $src.Height)
      $g.Dispose()
      $bmp.Save($jpg, $codec, $ep)
      $bmp.Dispose()
    } finally { $src.Dispose() }
    Remove-Item $raw -Force -ErrorAction SilentlyContinue
    $n++
    Say ("PAGE`t" + $jpg)
  }
  Say ("DONE`t$n")
} catch {
  Say ("ERROR`t" + (Clean $_.Exception.Message))
  exit 1
}
