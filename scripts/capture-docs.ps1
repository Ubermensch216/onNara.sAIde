param(
  [string]$ChromePath = ''
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

if (-not $ChromePath) {
  if (Test-Path 'C:\Program Files\Google\Chrome\Application\chrome.exe') {
    $ChromePath = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
  } elseif (Test-Path 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe') {
    $ChromePath = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
  } elseif (Test-Path 'C:\Program Files\Microsoft\Edge\Application\msedge.exe') {
    $ChromePath = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
  } else {
    throw "Chrome or Edge executable not found. Please provide -ChromePath argument."
  }
}
if (-not (Test-Path -LiteralPath $ChromePath)) { throw "Browser executable not found: $ChromePath" }

Invoke-WebRequest 'http://127.0.0.1:4175/' -UseBasicParsing -TimeoutSec 5 | Out-Null
$screenshotRoot = Join-Path $projectRoot 'docs\screenshots'
$captureRoot = Join-Path $projectRoot ('.output\docs-captures-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $screenshotRoot, $captureRoot | Out-Null

$views = @(
  @('panel', '01-chat.png', '520,940'),
  @('inbox', '08-inbox.png', '520,940'),
  @('approval', '02-approval.png', '520,940'),
  @('schedule', '07-schedule.png', '520,940'),
  @('automation', '06-automation.png', '520,940'),
  @('options', '03-settings.png', '1120,1000'),
  @('memory', '04-memory.png', '1120,1000'),
  @('presets', '05-presets.png', '1120,1000'),
  @('briefing', '09-briefing-settings.png', '1120,1000'),
  @('drafter', '10-drafter.png', '520,940'),
  @('drafter-refs', '12-drafter-references.png', '520,940'),
  @('templates', '11-template-manager.png', '520,940'),
  @('knowledge', '13-knowledge.png', '520,940'),
  @('knowledge-chat', '14-knowledge-chat.png', '520,940'),
  @('options-tongdal', '15-options-tongdal.png', '1120,1000'),
  @('drafter-review', '16-drafter-review.png', '520,940'),
  @('workplan-chat', '17-workplan.png', '520,940'),
  @('drafter-deidentify', '18-drafter-deidentify.png', '520,940'),
  @('drafter-deidentify-result', '19-drafter-deidentify-result.png', '520,940'),
  @('drafter-review-block', '20-drafter-review-block.png', '520,940'),
  @('templates-format', '21-template-format-editor.png', '520,940'),
  @('search-chat', '22-search.png', '520,940'),
  @('slash-menu', '23-slash-menu.png', '520,940'),
  @('analysis-confirm', '24-analysis-confirm.png', '520,940'),
  @('schedule-intent', '25-schedule-intent.png', '520,940'),
  @('onboarding', '26-onboarding.png', '520,940'),
  @('conversations', '27-conversations.png', '520,940'),
  @('options-agent', '28-options-agent.png', '1120,1000'),
  @('options-alerts', '29-options-alerts.png', '1120,1000'),
  @('options-access', '30-options-access.png', '1120,1000'),
  @('options-nunchi', '31-options-nunchi-backup.png', '1120,1000')
)

foreach ($view in $views) {
  $target = Join-Path $screenshotRoot $view[1]
  $profile = Join-Path $captureRoot $view[0]
  $arguments = @(
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    ('--user-data-dir="' + $profile + '"'), ('--window-size=' + $view[2]),
    '--hide-scrollbars', '--timeout=30000', '--virtual-time-budget=10000',
    ('--screenshot="' + $target + '"'), ('http://127.0.0.1:4175/?view=' + $view[0])
  )
  $started = Get-Date
  $captureProcess = Start-Process -FilePath $ChromePath -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru `
    -RedirectStandardOutput (Join-Path $captureRoot ($view[0] + '.txt')) `
    -RedirectStandardError (Join-Path $captureRoot ($view[0] + '.log'))
  if ($captureProcess.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $target)) {
    throw "Capture failed: $($view[0]). Inspect $captureRoot"
  }
  if ((Get-Item -LiteralPath $target).LastWriteTime -lt $started) { throw "Capture not updated: $target" }
  Write-Output $target
}
Write-Output "Capture logs and isolated profiles: $captureRoot"
