$ErrorActionPreference = "Stop"

# Load .env cleanly without overwriting existing process environment variables
if (Test-Path ".env") {
  Get-Content ".env" | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    $idx = $line.IndexOf("=")
    if ($idx -lt 1) { return }
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
    if ($k -and -not (Test-Path "Env:$k")) {
      Set-Item -Path "Env:$k" -Value $v
    }
  }
}

$w64bin = "$env:LOCALAPPDATA\w64devkit\bin"
if (Test-Path $w64bin) {
  $env:PATH = "$env:USERPROFILE\.cargo\bin;$w64bin;$env:PATH"
} else {
  $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
}
if (-not $env:RUSTFLAGS) {
  $env:RUSTFLAGS = "-C link-self-contained=yes"
}

if (-not $env:PORT) { $env:PORT = "3080" }
$port = $env:PORT

Write-Host "[lumenvault] Building LumenVault 3D..."
cargo build

$existing = Get-Process -Name "lumen_vault_3d" -ErrorAction SilentlyContinue
if ($existing) {
  $existing | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 300
}

Write-Host "[lumenvault] Starting Rust server on http://127.0.0.1:$port..."
$appProc = Start-Process -FilePath "target\debug\lumen_vault_3d.exe" -PassThru -NoNewWindow
$tunnelProc = $null

try {
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $res = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2
      if ($res.StatusCode -eq 200) { break }
    } catch {
      Start-Sleep -Milliseconds 250
    }
  }

  $publicUrl = $null
  $tunnelNote = "Local Only"

  if ($env:DISABLE_TUNNEL -ne "1") {
    if ($env:CF_TUNNEL_TOKEN) {
      $cfCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
      if ($cfCmd) {
        $tunnelProc = Start-Process -FilePath $cfCmd.Source -ArgumentList @("tunnel", "--no-autoupdate", "run", "--token", $env:CF_TUNNEL_TOKEN) -PassThru -NoNewWindow
        $tunnelNote = "Cloudflare Named Tunnel (Fixed Domain)"
        $publicUrl = "Check your Cloudflare Public Hostname"
      } else {
        $tunnelNote = "CF_TUNNEL_TOKEN set, nhung chua cai cloudflared (winget install Cloudflare.cloudflared)"
      }
    } elseif ($env:NGROK_AUTHTOKEN) {
      $ngrokCmd = Get-Command ngrok -ErrorAction SilentlyContinue
      if ($ngrokCmd) {
        & $ngrokCmd.Source config add-authtoken $env:NGROK_AUTHTOKEN *> $null
        if ($env:NGROK_DOMAIN) {
          $tunnelProc = Start-Process -FilePath $ngrokCmd.Source -ArgumentList @("http", "http://127.0.0.1:$port", "--url=https://$($env:NGROK_DOMAIN)") -PassThru -WindowStyle Hidden
          $tunnelNote = "Ngrok Static Domain (Fixed HTTPS)"
          $publicUrl = "https://$($env:NGROK_DOMAIN)"
        } else {
          $tunnelProc = Start-Process -FilePath $ngrokCmd.Source -ArgumentList @("http", "http://127.0.0.1:$port") -PassThru -WindowStyle Hidden
          $tunnelNote = "Ngrok Dynamic HTTPS"
          for ($j = 0; $j -lt 20; $j++) {
            try {
              $t = Invoke-RestMethod -Uri "http://127.0.0.1:4040/api/tunnels" -TimeoutSec 2
              $httpsTunnel = $t.tunnels | Where-Object { $_.public_url -like "https://*" } | Select-Object -First 1
              if ($httpsTunnel) { $publicUrl = $httpsTunnel.public_url; break }
            } catch {
              Start-Sleep -Milliseconds 350
            }
          }
        }
      } else {
        $tunnelNote = "NGROK_AUTHTOKEN da dat, hay cai ngrok: winget install Ngrok.Ngrok"
      }
    }
  }

  Write-Host ""
  Write-Host "================================================================"
  Write-Host " LumenVault 3D dang chay (Port :$port)"
  Write-Host "----------------------------------------------------------------"
  Write-Host " Che do:       $tunnelNote"
  if ($publicUrl) {
    Write-Host " HTTPS URL:    $publicUrl"
  }
  Write-Host " Local URL:    http://127.0.0.1:$port"
  Write-Host " Health API:   http://127.0.0.1:$port/api/health"
  Write-Host " Nhan Ctrl+C de dung server."
  Write-Host "================================================================"
  Write-Host ""

  Wait-Process -Id $appProc.Id
} finally {
  if ($tunnelProc -and -not $tunnelProc.HasExited) {
    Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue
  }
  if ($appProc -and -not $appProc.HasExited) {
    Stop-Process -Id $appProc.Id -Force -ErrorAction SilentlyContinue
  }
}
