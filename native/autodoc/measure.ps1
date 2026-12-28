#Requires -Version 7.4
# Run from the repository root after both source builds. All profiles are synthetic.
$ErrorActionPreference = 'Stop'

function Measure-AutoDocProcess {
    param([string]$Executable, [string]$Arguments, [hashtable]$Environment, [string]$Label)
    $stdout = Join-Path $profileDir "$Label.stdout.log"
    $stderr = Join-Path $profileDir "$Label.stderr.log"
    $process = Start-Process -FilePath $Executable -ArgumentList $Arguments -Environment $Environment -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    try {
        Start-Sleep -Seconds 18
        if ($process.HasExited) { throw "$Label exited early. See $stderr" }
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id)"
        $ids = @($process.Id) + @($children | ForEach-Object ProcessId)
        $sample = Get-Process -Id $ids
        $bytes = ($sample | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
        [PSCustomObject]@{ App = $Label; Processes = $sample.Count; PrivateMiB = [math]::Round($bytes / 1MB, 1) }
    } finally {
        if (!$process.HasExited) {
            $null = $process.CloseMainWindow()
            if (!$process.WaitForExit(3000)) { $process.Kill($true) }
        }
    }
}

$native = (Resolve-Path native/autodoc/target/release/autodoc.exe).Path
$electron = (Resolve-Path node_modules/electron/dist/electron.exe).Path
$entry = (Resolve-Path out/main/index.js).Path
$profileDir = node native/autodoc/fixture.mjs
if ($LASTEXITCODE -ne 0 -or !$profileDir) { throw 'Fixture creation failed' }
Write-Host "Synthetic profile and logs in $profileDir"
foreach ($query in 'schedule', 'lighthouse') {
    foreach ($run in 1..5) {
        $result = & $native --benchmark $profileDir $query
        if ($LASTEXITCODE -ne 0 -or $result -notmatch 'meetings=200 skipped=0 hits=200 ') { throw "Unexpected benchmark result $result" }
        Write-Host "$query $run $result"
    }
}
Measure-AutoDocProcess $native "--read-only `"$profileDir`"" @{} 'GPUI'
# Only the E2E process can write the profile. Run it last.
@{
    onboardingComplete = $true
    onboardingLanguageConfirmed = $true
    meetingLanguageAnnouncementDismissed = $true
    analyticsConsent = $false
    launchAtLogin = $false
    whatsNewSeenVersion = '1.3.6'
} | ConvertTo-Json | Set-Content (Join-Path $profileDir 'autodoc-prefs.json')
$envOverrides = @{
    ELECTRON_RUN_AS_NODE = $null
    AUTODOC_E2E = '1'
    AUTODOC_TEST_MODE = '1'
    AUTODOC_TEST_USER_DATA_DIR = $profileDir
    NODE_ENV = 'test'
    AUTODOC_ASK_AI_INDEX_PREWARM = '0'
    AUTODOC_E2E_SKIP_LOCAL_PROCESSING = '1'
}
Measure-AutoDocProcess $electron "`"$entry`" --autodoc-e2e-profile=`"$profileDir`"" $envOverrides 'Electron'
