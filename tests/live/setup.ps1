# Prepares a Windows virtual machine for the live tests. Run it once as administrator:
#   powershell -ExecutionPolicy Bypass -File setup.ps1 -HostAddress ADDRESS
# ADDRESS is the address of the computer that runs the tests, as displayed by its setup command.
# To undo the changes, run it again with -Remove. See docs/live-testing.md.
param([switch]$Remove, [string]$HostAddress)
$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw 'Run this script in a terminal that was opened with "Run as administrator".' }

$user = 'coplay'
$description = 'Coplay live tests'
$task = 'CoplayChrome'
$rule = 'Coplay-SSH'
$folder = Join-Path $env:ProgramData 'CoplayLive'
$ssh = Join-Path $env:ProgramData 'ssh'
$keys = Join-Path $ssh 'coplay_authorized_keys'
$config = Join-Path $ssh 'sshd_config'
$logon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$begin = '# Coplay live tests: begin'
$end = '# Coplay live tests: end'

function Write-Lines($path, $lines) {
  [IO.File]::WriteAllLines($path, [string[]]@($lines), (New-Object Text.UTF8Encoding $false))
}
# Returns the SSH configuration without the blocks that this script added.
function Read-Config {
  $inside = $false
  foreach ($line in Get-Content $config) {
    if ($line -eq $begin) { $inside = $true }
    if (-not $inside) { $line }
    if ($line -eq $end) { $inside = $false }
  }
}

$account = Get-LocalUser -Name $user -ErrorAction SilentlyContinue
if ($account -and $account.Description -ne $description) { throw "An unrelated account named $user already exists." }

if ($Remove) {
  if ((Get-ItemProperty $logon).DefaultUserName -eq $user) { Set-ItemProperty $logon AutoAdminLogon '0' }
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Remove-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue
  if (Test-Path $config) { Write-Lines $config @(Read-Config) }
  Remove-Item $keys -Force -ErrorAction SilentlyContinue
  if (Get-Service sshd -ErrorAction SilentlyContinue) {
    Stop-Service sshd
    Set-Service sshd -StartupType Manual
  }
  if ($account) { Remove-LocalUser -Name $user }
  Write-Host "Removed the test account, its SSH access and automatic sign-in. Delete $folder to remove the Chrome profile."
  exit
}

if ($HostAddress -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw 'Specify the address of the computer that runs the tests with -HostAddress.' }
$public = (Get-Content (Join-Path $PSScriptRoot 'coplay-live.pub') -Raw).Trim()
if ($public -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+ coplay-live$') { throw 'coplay-live.pub is missing or invalid.' }
$chrome = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) |
  ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { throw 'Install Google Chrome for all users first.' }

# Windows accepts a blank password only at the local screen, not over the network.
if (-not $account) {
  net user $user /add | Out-Null
  if ($LASTEXITCODE) { throw 'Windows could not create the test account.' }
}
Set-LocalUser -Name $user -Description $description -PasswordNeverExpires $true

Write-Host 'Installing the OpenSSH server. This can take several minutes.'
$capability = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Select-Object -First 1
if ($capability.State -ne 'Installed') { Add-WindowsCapability -Online -Name $capability.Name | Out-Null }
Disable-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue
# The first start creates the configuration and the host keys.
Start-Service sshd
Set-Service sshd -StartupType Automatic

# The key permits only a tunnel to Chrome. It cannot run commands or copy files.
Write-Lines $keys "restrict,port-forwarding,permitopen=`"127.0.0.1:9333`",command=`"exit`",from=`"$HostAddress`" $public"
# sshd ignores this file if other users can change it. The SIDs are Administrators and SYSTEM.
icacls $keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' /grant "${user}:R" | Out-Null

# The first occurrence of a setting applies, so global settings precede the existing lines.
$existing = @(Read-Config)
$global = @($begin, "AllowUsers $user", 'PasswordAuthentication no', $end)
$match = @($begin, "Match User $user", '  AuthorizedKeysFile __PROGRAMDATA__/ssh/coplay_authorized_keys', $end)
Write-Lines $config ($global + $existing + $match)
Restart-Service sshd

Remove-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue
New-NetFirewallRule -Name $rule -DisplayName 'Coplay live tests (SSH from the VM host)' -Direction Inbound `
  -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $HostAddress | Out-Null

# The profile contains the Peacock session, so only the test account can access it.
New-Item -ItemType Directory -Force $folder | Out-Null
icacls $folder /inheritance:r /grant '*S-1-5-32-544:(OI)(CI)F' /grant '*S-1-5-18:(OI)(CI)F' /grant "${user}:(OI)(CI)M" | Out-Null

# Chrome permits remote debugging only with a separate profile. The port accepts only local connections.
$start = Join-Path $folder 'chrome.ps1'
Write-Lines $start @(
  '# Starts Chrome for the live tests and restarts it after it closes.',
  'while ($true) {',
  "  Start-Process -Wait -FilePath '$chrome' -ArgumentList '--user-data-dir=$folder\profile', '--remote-debugging-port=9333', '--no-first-run', '--no-default-browser-check', 'https://www.peacocktv.com/'",
  '  Start-Sleep 3',
  '}')
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-WindowStyle Hidden -ExecutionPolicy Bypass -File `"$start`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:COMPUTERNAME\$user"
$principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$user" -LogonType Interactive
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

powercfg /change standby-timeout-ac 0
# Skip the privacy questions at the first sign-in of a new account.
$privacy = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE'
New-Item $privacy -Force | Out-Null
Set-ItemProperty $privacy DisablePrivacyExperience 1 -Type DWord

Set-ItemProperty $logon AutoAdminLogon '1'
Set-ItemProperty $logon DefaultUserName $user
Set-ItemProperty $logon DefaultDomainName $env:COMPUTERNAME
Set-ItemProperty $logon DefaultPassword ''

$hostKey = ((Get-Content (Join-Path $ssh 'ssh_host_ed25519_key.pub') -Raw).Trim() -split ' ')[0..1] -join ' '
Write-Lines (Join-Path $PSScriptRoot 'coplay-live.json') (@{user = $user; hostKey = $hostKey} | ConvertTo-Json)

Write-Host ''
Write-Host "Setup is complete. Restart Windows. It signs in to the $user account and opens Chrome."
Write-Host 'Sign in to Peacock in that window.'
