#Requires -Version 7.0
<#
.SYNOPSIS
  The owner's one-time setup that lets the engines coordinate on their own.

.DESCRIPTION
  Run it on the PC that runs Index Engine, with the GitHub CLI signed in as the repository owner.

    (no switch)  Reports what is done and what is left. Changes nothing.
    -Apply       Does each missing step, asking before each one.
    -Enforce     Switches AEO's shared page locks from observe to enforce, only when AEO's own report says ready.

  Tokens are never printed, logged or written to disk: they go from Index Engine's local file, or a hidden prompt,
  through standard input straight into GitHub's secret store. The dashboard's Cloudflare settings (step 3) are shown,
  not set: they live in the Cloudflare account that hosts websites-command-center.pages.dev.
#>
[CmdletBinding()]
param(
  [switch]$Apply,
  [switch]$Enforce,
  [string]$IndexEngineDir = 'D:\Claude\SEO-Setup\index-engine',
  [string]$IndexEngineConfig = 'D:\Claude\SEO-Setup\Index-Engine-Dashboard.json'
)
$ErrorActionPreference = 'Stop'
$Owner = 'douphealth'
$LockStore = 'github://douphealth/amazon-optimization@ace-locks'
$PatPage = 'https://github.com/settings/personal-access-tokens/new'

function Write-State([string]$State, [string]$Text) {
  $color = @{ DONE = 'Green'; TODO = 'Yellow'; WAIT = 'Cyan'; FAIL = 'Red' }[$State]
  Write-Host ('  [{0}] {1}' -f $State, $Text) -ForegroundColor $color
}
function Invoke-Gh {
  # gh with its exit code checked: a failed write must never look like success.
  $out = & gh @args
  if ($LASTEXITCODE -ne 0) { throw "gh $($args[0..1] -join ' ') failed (exit $LASTEXITCODE)." }
  $out
}
function Set-RepoSecret([string]$Repo, [string]$Name, [string]$Value) {
  # Through standard input, so the value never appears in a command line (gh trims the trailing newline).
  $Value | & gh secret set $Name -R "$Owner/$Repo" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not store $Name in $Owner/$Repo (exit $LASTEXITCODE)." }
}
function Get-SecretNames([string]$Repo) { @(Invoke-Gh secret list -R "$Owner/$Repo" --json name --jq '.[].name') }
function Get-RepoVariable([string]$Repo, [string]$Name) {
  $v = & gh variable get $Name -R "$Owner/$Repo" 2>$null
  if ($LASTEXITCODE -ne 0) { return $null }
  "$v".Trim()
}
function Get-Field($Object, [string]$Name) {
  if ($null -ne $Object -and $Object.PSObject.Properties[$Name]) { $Object.$Name } else { $null }
}
function Confirm-Step([string]$Question) {
  if (-not $Apply) { return $false }
  (Read-Host "  $Question [y/N]") -match '^\s*(y|yes|ν|ναι)\s*$'
}
function Get-AeoReport {
  # AEO's own coordination report, from the public main branch (no token needed).
  try { Invoke-RestMethod -Uri "https://raw.githubusercontent.com/$Owner/aeo-optimization/main/data/connections.json" -TimeoutSec 30 }
  catch { $null }
}
function Get-LastDispatchId([string]$Repo, [string]$Workflow) {
  $runs = @(Invoke-Gh run list -R "$Owner/$Repo" --workflow $Workflow --event workflow_dispatch --limit 1 --json databaseId | ConvertFrom-Json)
  if ($runs.Count) { [int64]$runs[0].databaseId } else { [int64]0 }
}
function Wait-Dispatch([string]$Repo, [string]$Workflow, [int64]$Before) {
  # The run this dispatch queued is the first workflow_dispatch run with a higher id than the newest one before it.
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 3
    $id = Get-LastDispatchId $Repo $Workflow
    if ($id -gt $Before) {
      & gh run watch $id -R "$Owner/$Repo" --exit-status --interval 10 | Out-Null
      return ($LASTEXITCODE -eq 0)
    }
  }
  throw "The $Workflow run did not appear within a minute."
}
function Test-LockToken([string]$Token) {
  # Read the lock branch, then create a blob that no branch points to: write access is proven without a commit,
  # a branch or a workflow run (GitHub garbage-collects unreferenced blobs).
  $h = @{ Authorization = "Bearer $Token"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28'; 'User-Agent' = 'wcc-setup' }
  $base = "https://api.github.com/repos/$Owner/amazon-optimization"
  try { $null = Invoke-RestMethod -Uri "$base/git/ref/heads/ace-locks" -Headers $h -TimeoutSec 30 }
  catch { throw "The token cannot read $Owner/amazon-optimization (HTTP $([int]$_.Exception.Response.StatusCode)). Select that repository, Contents: Read and write." }
  try {
    $body = '{"content":"websites-command-center lock-token probe","encoding":"utf-8"}'
    $null = Invoke-RestMethod -Method Post -Uri "$base/git/blobs" -Headers $h -ContentType 'application/json' -Body $body -TimeoutSec 30
  } catch { throw "The token can read but not write $Owner/amazon-optimization (HTTP $([int]$_.Exception.Response.StatusCode)). Contents must be Read and write." }
}

$null = Get-Command gh -ErrorAction Stop
& gh auth status *> $null
if ($LASTEXITCODE -ne 0) { throw 'Sign in first: gh auth login' }
Write-Host ($Apply ? 'Apply mode: every change asks first.' : 'Report only. Run with -Apply to do the missing steps.')
$report = Get-AeoReport
$left = 0

# 1. Index Engine publishes its page claims, so AEO knows which pages Index Engine is working on.
Write-Host "`n1. Index Engine shares its page claims with AEO"
$names = Get-SecretNames 'index-engine'
$hasClaims = ($names -contains 'DASHBOARD_URL') -and ($names -contains 'ENGINE_TOKEN')
$last = @(Invoke-Gh run list -R "$Owner/index-engine" --workflow coord-publish.yml --branch main --limit 1 --json conclusion | ConvertFrom-Json) | Select-Object -First 1
$claims = Get-Field $report 'index_engine'
$sites = $claims ? @($claims.PSObject.Properties) : @()
$published = @($sites | Where-Object { "$($_.Value)" -like 'Index Engine claims: published*' }).Count
if ($hasClaims -and $last -and $last.conclusion -eq 'success') {
  Write-State DONE "Secrets set and the last 'Publish coordination claims' run passed. AEO reads claims on $published of $($sites.Count) sites (it updates on its next run)."
} elseif ($hasClaims) {
  $left++
  Write-State FAIL "Secrets set, but the last run ended '$($last.conclusion)'. Details: gh run list -R $Owner/index-engine --workflow coord-publish.yml"
} else {
  $left++
  Write-State TODO "DASHBOARD_URL and ENGINE_TOKEN are missing in $Owner/index-engine, so AEO reads claims on $published of $($sites.Count) sites."
  $updater = Join-Path $IndexEngineDir 'engine\update.py'
  if (-not (Test-Path $updater) -or -not (Select-String -Path $updater -Pattern 'DATA_ONLY' -Quiet)) {
    Write-State FAIL "Update the PC's Index Engine first ($IndexEngineDir): an older engine treats claim commits as code updates."
  } elseif (-not (Test-Path $IndexEngineConfig)) {
    Write-State FAIL "Not found: $IndexEngineConfig"
  } elseif (Confirm-Step 'Store DASHBOARD_URL and ENGINE_TOKEN from Index-Engine-Dashboard.json, then run the workflow once?') {
    $cfg = Get-Content -Raw $IndexEngineConfig | ConvertFrom-Json
    $url = "$(Get-Field $cfg 'url')"
    if ($url -notmatch '^https://\S+$' -or "$(Get-Field $cfg 'token')".Length -lt 16) { throw 'Index-Engine-Dashboard.json needs an https url and a token.' }
    Set-RepoSecret 'index-engine' 'DASHBOARD_URL' $url
    Set-RepoSecret 'index-engine' 'ENGINE_TOKEN' "$($cfg.token)"
    $cfg = $null
    $before = Get-LastDispatchId 'index-engine' 'coord-publish.yml'
    Invoke-Gh workflow run coord-publish.yml -R "$Owner/index-engine" --ref main | Out-Null
    if (Wait-Dispatch 'index-engine' 'coord-publish.yml' $before) {
      $left--
      Write-State DONE 'Claims published. AEO reads them on its next run; the dashboard turns this step green then.'
    } else {
      Write-State FAIL "The run failed. To roll back (docs/hosted-runner.md): gh secret delete ENGINE_TOKEN -R $Owner/index-engine"
    }
  }
}

# 2. AEO takes the same page locks as ACE before it saves: observe first, enforce once AEO's own evidence is ready.
Write-Host "`n2. AEO takes the shared page locks before it saves"
$names = Get-SecretNames 'aeo-optimization'
$hasLocks = ($names -contains 'AEO_LOCKS_TOKEN') -and ($names -contains 'AEO_LOCKS_URL')
$mode = (Get-RepoVariable 'aeo-optimization' 'AEO_SHARED_LOCKS') ?? 'observe'
$locks = Get-Field $report 'shared_locks'
$ready = (Get-Field $locks 'ready') -eq $true
$gap = @(Get-Field $locks 'gaps') | Select-Object -First 1
if ($mode -eq 'enforce' -and -not $hasLocks) {
  $left++
  Write-State FAIL 'AEO_SHARED_LOCKS=enforce without the lock secrets: AEO refuses every WordPress save. Set it back to observe or add the token.'
} elseif ($mode -eq 'off') {
  $left++
  Write-State TODO "AEO_SHARED_LOCKS is off. To turn it back on: gh variable set AEO_SHARED_LOCKS -R $Owner/aeo-optimization --body observe"
} elseif ($hasLocks -and $mode -eq 'enforce') {
  Write-State DONE 'Enforced: AEO skips pages another engine holds.'
} elseif ($hasLocks) {
  if ($Enforce -and $ready) {
    Invoke-Gh variable set AEO_SHARED_LOCKS -R "$Owner/aeo-optimization" --body enforce | Out-Null
    Write-State DONE 'Switched to enforce: AEO now skips pages another engine holds.'
  } elseif ($ready) {
    $left++
    Write-State TODO 'Observe mode, and AEO reports it is ready to enforce. Run again with -Enforce to switch.'
  } else {
    Write-State WAIT ("Observe mode: locks taken and logged, no save blocked. Not ready to enforce yet" + ($gap ? ": $gap" : ' (waiting for AEO''s next report)') + ($Enforce ? ' Not switched.' : ''))
  }
} else {
  $left++
  Write-State TODO "AEO saves without page locks (AEO_LOCKS_TOKEN and AEO_LOCKS_URL are missing in $Owner/aeo-optimization)."
  if (Confirm-Step 'Create the aeo-locks token now? A browser page opens; you create the token there.') {
    Start-Process "${PatPage}?name=aeo-locks&description=AEO+shared+page+locks&target_name=$Owner&expires_in=90&contents=write"
    Write-Host "  On that page: Resource owner $Owner, Only select repositories: amazon-optimization,"
    Write-Host '  Repository permissions: Contents = Read and write (nothing else). Generate the token and copy it.'
    $secure = Read-Host '  Paste the token here (hidden)' -AsSecureString
    $token = [Net.NetworkCredential]::new('', $secure).Password
    try {
      if ($token.Length -lt 20) { throw 'That does not look like a token.' }
      Test-LockToken $token
      Set-RepoSecret 'aeo-optimization' 'AEO_LOCKS_TOKEN' $token
      Set-RepoSecret 'aeo-optimization' 'AEO_LOCKS_URL' $LockStore
      $left--
      Write-State DONE 'Lock secrets stored. AEO stays in observe (no save is blocked) until its report says ready; then run with -Enforce.'
    } finally {
      $token = $null
      $secure.Dispose()
    }
  }
}

# 3. The dashboard's own settings, in the Cloudflare account that hosts it (its Overview shows them too).
Write-Host "`n3. Dashboard settings in Cloudflare: Workers & Pages > websites-command-center > Settings > Variables and Secrets"
Write-Host '  GITHUB_READ_TOKEN  fine-grained token, the six repositories, read-only Contents, Actions, Issues, Pull requests:'
Write-Host "                     ${PatPage}?name=wcc-read&target_name=$Owner&expires_in=90&contents=read&actions=read&issues=read&pull_requests=read"
Write-Host '  WCC_ENABLE_ACTIONS yes'
Write-Host '  WCC_ACTIONS_TOKEN  a different token, the six repositories, Actions and Issues: Read and write:'
Write-Host "                     ${PatPage}?name=wcc-actions&target_name=$Owner&expires_in=90&actions=write&issues=write"
Write-Host '  Then Deployments > latest production deployment > Retry deployment.'

Write-Host ''
if ($left -le 0) { Write-Host 'GitHub side: nothing left. The dashboard Overview shows the Cloudflare side.' -ForegroundColor Green }
else { Write-Host "GitHub side: $left step(s) left." -ForegroundColor Yellow }
