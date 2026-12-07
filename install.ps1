# Generated from templates/install.ps1.tmpl by scripts/render.mjs. Edit the template, then run npm run render.
#
# Rad Agent installer for Windows (PowerShell 5.1 or newer).
#
# Usage:
#   irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
#   $env:RAD_AGENT_VERSION = '0.1.0'; irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://github.com/MetalHexx/rad-agent/releases/latest/download/install.ps1))) -Version 0.1.0 -NoStart
#
# Parameters: -Version <v>  -Force  -NoStart  -NoModifyPath  -InstallGit Ask|Yes|No (default Ask)
# Environment: RAD_AGENT_VERSION, RAD_AGENT_INSTALL_DIR (default %LOCALAPPDATA%\rad-agent),
#   RAD_AGENT_RELEASE_BASE_URL, RAD_AGENT_NO_MODIFY_PATH=1, RAD_AGENT_NO_START=1,
#   RAD_AGENT_INSTALL_GIT=ask|yes|no
#
# The whole script is one function plus a final call, so a download that is cut short never runs partway.
# It never calls exit when piped to iex (that would close the user's window); it sets $LASTEXITCODE instead.
param(
    [string]$Version = '',
    [switch]$Force,
    [switch]$NoStart,
    [switch]$NoModifyPath,
    [string]$InstallGit = ''
)

function Install-RadAgent {
    param(
        [string]$Version = '',
        [switch]$Force,
        [switch]$NoStart,
        [switch]$NoModifyPath,
        [string]$InstallGit = ''
    )

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}

    $productName = 'Rad Agent'
    $command = 'rad-agent'
    $stateDirName = '.rad'
    $defaultBaseUrl = 'https://github.com/MetalHexx/rad-agent/releases'
    $gitInstallCommand = 'winget install --id Git.Git -e --source winget'
    $pid_ = $PID
    $ctx = @{ Tmp = ''; Partial = ''; PartialGit = '' }

    function Write-Step([int]$n, [string]$text) {
        Write-Host ''
        Write-Host ('[{0}/6] {1}' -f $n, $text)
    }

    function Test-Interactive {
        try {
            return ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected)
        } catch {
            return $false
        }
    }

    function Read-YesNo([string]$prompt) {
        Write-Host -NoNewline $prompt
        $answer = Read-Host
        return ($answer -eq '' -or $answer -match '^[Yy]')
    }

    function Remove-Quietly([string]$path) {
        try {
            if (Test-Path -LiteralPath $path) {
                if (Test-Path -LiteralPath $path -PathType Container) {
                    [IO.Directory]::Delete($path, $true)
                } else {
                    [IO.File]::Delete($path)
                }
            }
        } catch {}
    }

    # Moves $path aside to $aside and removes it best-effort, so it never lingers under a real name.
    function Retire-Folder([string]$path, [string]$aside) {
        try {
            Remove-Quietly $aside
            Move-Item -LiteralPath $path -Destination $aside
            Remove-Quietly $aside
        } catch {}
    }

    # Returns 0 when the file was saved, 404 when the server said not found, -1 for any other failure.
    function Save-Url([string]$url, [string]$dest, [hashtable]$headers) {
        try {
            if ($headers) {
                Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest -Headers $headers
            } else {
                Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest
            }
            return 0
        } catch {
            $code = 0
            try {
                if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
            } catch {}
            if ($code -eq 404) { return 404 }
            return -1
        }
    }

    function Stop-Download([int]$status, [string]$url, [bool]$explicit, [string]$version) {
        if ($status -eq 404) {
            if ($explicit) {
                throw "Version $version was not found: $url does not exist. Check the version number and run this again. Nothing was installed."
            }
            throw "No release was found at $url. Nothing was installed."
        }
        throw "Could not download $url. Check your internet connection or proxy settings, then run this again. Nothing was installed."
    }

    function Get-FileSha256([string]$path) {
        return (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLower()
    }

    function Test-Build([string]$dir, [string]$version, [bool]$strict) {
        try {
            $info = [IO.File]::ReadAllText((Join-Path $dir 'build.json')) | ConvertFrom-Json
            if ($info.version -ne $version) { return $false }
        } catch {
            return $false
        }
        if ($strict) {
            if (-not (Test-Path -LiteralPath (Join-Path $dir "bin\$command.cmd") -PathType Leaf)) { return $false }
            if (-not (Test-Path -LiteralPath (Join-Path $dir 'node\node.exe') -PathType Leaf)) { return $false }
        }
        return $true
    }

    function Expand-Build([string]$zip, [string]$dest) {
        $ErrorActionPreference = 'Continue'
        $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
        if (Test-Path -LiteralPath $tar) {
            & $tar -xf $zip -C $dest 2>$null
            if ($LASTEXITCODE -eq 0) { return }
            Remove-Quietly $dest
            [void](New-Item -ItemType Directory -Force -Path $dest)
        }
        $ErrorActionPreference = 'Stop'
        Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force
    }

    function Assert-Writable([string]$dir, [string]$envName) {
        $probe = Join-Path $dir ".write-test.$pid_"
        try {
            [void](New-Item -ItemType Directory -Force -Path $dir)
            [IO.File]::WriteAllText($probe, 'x')
            [IO.File]::Delete($probe)
        } catch {
            Remove-Quietly $probe
            throw "Cannot write to $dir. Set $envName to a folder you can write to and run this again. Nothing was installed."
        }
    }

    function Write-Shim([string]$root) {
        $lines = @(
            '@echo off',
            'setlocal',
            'set "RA_ROOT=%~dp0.."',
            'set "RA_V="',
            'set /p RA_V=<"%RA_ROOT%\current"',
            'if not defined RA_V (echo rad-agent: no active version. Re-run the installer. 1>&2 & exit /b 1)',
            '"%RA_ROOT%\versions\%RA_V%\bin\rad-agent.cmd" %*'
        )
        $text = ($lines -join "`r`n") + "`r`n"
        $tmp = Join-Path $root "bin\.$command.tmp.$pid_"
        [IO.File]::WriteAllText($tmp, $text, (New-Object Text.UTF8Encoding $false))
        Move-Item -LiteralPath $tmp -Destination (Join-Path $root "bin\$command.cmd") -Force
    }

    function Sync-UserPath([string]$binDir) {
        $key = Get-Item 'HKCU:\Environment'
        $raw = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
        $wanted = $binDir.TrimEnd('\')
        $present = $false
        foreach ($entry in ($raw -split ';')) {
            if ($entry.Trim() -eq '') { continue }
            $expanded = [Environment]::ExpandEnvironmentVariables($entry.Trim()).TrimEnd('\')
            if ($expanded -ieq $wanted) { $present = $true }
        }
        if ($present) {
            Write-Host "$binDir is already on your user PATH."
        } else {
            $updated = $binDir
            if ($raw.Trim() -ne '') { $updated = $raw.TrimEnd(';') + ';' + $binDir }
            Set-ItemProperty -Path 'HKCU:\Environment' -Name 'Path' -Value $updated -Type ExpandString
            Write-Host "Added $binDir to your user PATH."
        }
        try {
            if (-not ('RAD_AGENT.NativeMethods' -as [type])) {
                Add-Type -Namespace 'RAD_AGENT' -Name 'NativeMethods' -MemberDefinition '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
            }
            $result = [UIntPtr]::Zero
            [void][RAD_AGENT.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
        } catch {}
        $sessionDirs = @($env:Path -split ';' | ForEach-Object { $_.TrimEnd('\') })
        if ($sessionDirs -notcontains $wanted) { $env:Path = "$binDir;$env:Path" }
    }

    # Finds Git Bash specifically, in the same order as the product's own lookup. A bash.exe on PATH never counts.
    function Find-GitBash([string]$root) {
        $stateDir = $env:RAD_AGENT_HOME
        if (-not $stateDir) { $stateDir = Join-Path $env:USERPROFILE $stateDirName }
        try {
            $settings = [IO.File]::ReadAllText((Join-Path $stateDir 'agent\settings.json')) | ConvertFrom-Json
            if ($settings.shellPath -is [string] -and $settings.shellPath) { return $settings.shellPath }
        } catch {}

        $candidates = @()
        if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Git\bin\bash.exe') }
        if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Git\bin\bash.exe') }
        $candidates += (Join-Path $root 'git\bin\bash.exe')
        foreach ($candidate in $candidates) {
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }

        foreach ($dir in ($env:Path -split ';')) {
            $dir = $dir.Trim().Trim('"')
            if (-not $dir) { continue }
            $gitExe = Join-Path $dir 'git.exe'
            if (-not (Test-Path -LiteralPath $gitExe -PathType Leaf)) { continue }
            $ErrorActionPreference = 'Continue'
            $reported = $null
            try {
                $reported = (& $gitExe var GIT_SHELL_PATH 2>$null | Select-Object -First 1)
                if ($LASTEXITCODE -ne 0) { $reported = $null }
            } catch {
                $reported = $null
            }
            if (-not $reported) { return $null }
            $shell = ([string]$reported).Trim().Replace('/', '\')
            $suffix = '\usr\bin\sh.exe'
            if (-not $shell.ToLower().EndsWith($suffix)) { return $null }
            $bash = $shell.Substring(0, $shell.Length - $suffix.Length) + '\bin\bash.exe'
            if (Test-Path -LiteralPath $bash -PathType Leaf) { return $bash }
            return $null
        }
        return $null
    }

    # Installs Portable Git for Windows (official releases only) into <root>\git. Returns $true on success.
    function Install-PortableGit([string]$root, [string]$arch, [string]$tmp) {
        try {
            $headers = @{ 'User-Agent' = 'rad-agent-installer'; 'Accept' = 'application/vnd.github+json' }
            if ($env:GITHUB_TOKEN) { $headers['Authorization'] = "Bearer $env:GITHUB_TOKEN" }
            $release = Invoke-RestMethod -UseBasicParsing -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers $headers
            $pattern = '^PortableGit-.*-64-bit\.7z\.exe$'
            if ($arch -eq 'arm64') { $pattern = '^PortableGit-.*-arm64\.7z\.exe$' }
            $asset = @($release.assets | Where-Object { $_.name -match $pattern }) | Select-Object -First 1
            if (-not $asset) { throw "the latest Git for Windows release ($($release.tag_name)) has no Portable Git for $arch" }
            if (-not ([string]$asset.browser_download_url).StartsWith('https://github.com/git-for-windows/git/releases/download/')) {
                throw 'the Portable Git download is not hosted by Git for Windows'
            }
            $match = [regex]::Match([string]$release.body, '(?m)^\s*\|?\s*' + [regex]::Escape($asset.name) + '\s*\|\s*([a-fA-F0-9]{64})\s*\|?\s*$')
            if (-not $match.Success) { throw "the release notes do not list a checksum for $($asset.name)" }
            $expected = $match.Groups[1].Value.ToLower()

            Write-Host "Downloading $($asset.name) ($($release.tag_name))."
            $exe = Join-Path $tmp $asset.name
            $status = Save-Url $asset.browser_download_url $exe $null
            if ($status -ne 0) { throw "could not download $($asset.browser_download_url)" }
            if ((Get-FileSha256 $exe) -ne $expected) { throw "the checksum of $($asset.name) did not match" }

            $partial = Join-Path $root 'git.partial'
            $ctx.PartialGit = $partial
            Remove-Quietly $partial
            $run = Start-Process -FilePath $exe -ArgumentList '-y', "-o`"$partial`"" -Wait -PassThru -WindowStyle Hidden
            if ($run.ExitCode -ne 0) { throw "the Portable Git extractor exited with code $($run.ExitCode)" }
            if (-not (Test-Path -LiteralPath (Join-Path $partial 'bin\bash.exe') -PathType Leaf)) { throw 'the Portable Git download has no bin\bash.exe' }

            $final = Join-Path $root 'git'
            if (Test-Path -LiteralPath $final) { Retire-Folder $final (Join-Path $root ".git.old.$pid_") }
            Move-Item -LiteralPath $partial -Destination $final
            $ctx.PartialGit = ''
            Write-Host "Installed Git for Windows to $final."
            return $true
        } catch {
            Write-Host "Could not install Git for Windows: $($_.Exception.Message)" -ForegroundColor Red
            return $false
        } finally {
            if ($ctx.PartialGit) { Remove-Quietly $ctx.PartialGit; $ctx.PartialGit = '' }
        }
    }

    try {
        if (-not $Version) { $Version = $env:RAD_AGENT_VERSION }
        $explicit = [bool]$Version
        if (-not $InstallGit) { $InstallGit = $env:RAD_AGENT_INSTALL_GIT }
        if (-not $InstallGit) { $InstallGit = 'ask' }
        $gitMode = $InstallGit.ToLower()
        if (@('ask', 'yes', 'no') -notcontains $gitMode) { throw "-InstallGit must be Ask, Yes or No, but it is: $InstallGit" }
        $modifyPath = -not ($NoModifyPath -or $env:RAD_AGENT_NO_MODIFY_PATH -eq '1')
        $offerStart = -not ($NoStart -or $env:RAD_AGENT_NO_START -eq '1')

        $root = $env:RAD_AGENT_INSTALL_DIR
        if (-not $root) {
            $localAppData = $env:LOCALAPPDATA
            if (-not $localAppData) { $localAppData = Join-Path $env:USERPROFILE 'AppData\Local' }
            $root = Join-Path $localAppData $command
        } elseif (-not [IO.Path]::IsPathRooted($root)) {
            throw "RAD_AGENT_INSTALL_DIR must be an absolute path, but it is: $root"
        }
        $root = $root.TrimEnd('\')

        $baseUrl = $env:RAD_AGENT_RELEASE_BASE_URL
        $baseOverridden = [bool]$baseUrl
        if (-not $baseUrl) { $baseUrl = $defaultBaseUrl }
        $baseUrl = $baseUrl.TrimEnd('/')
        if ($baseUrl -like 'http://*') {
            if (-not $baseOverridden) { throw 'Refusing to download over plain http.' }
            Write-Host "Warning: downloading over plain http from $baseUrl."
        } elseif ($baseUrl -notlike 'https://*') {
            throw "RAD_AGENT_RELEASE_BASE_URL must start with https:// (or http:// for local testing), but it is: $baseUrl"
        }

        Write-Step 1 'Checking your system'
        # The environment variables are always set, and PROCESSOR_ARCHITEW6432 holds the real CPU when this shell runs
        # under emulation (an x64 PowerShell on an Arm machine). RuntimeInformation is only a fallback: in some Windows
        # PowerShell sessions it answers with nothing, and calling a method on that stopped the installer.
        $osArch = $env:PROCESSOR_ARCHITEW6432
        if (-not $osArch) { $osArch = $env:PROCESSOR_ARCHITECTURE }
        if (-not $osArch) {
            try { $osArch = [string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture } catch {}
        }
        if (-not $osArch) { throw "Could not tell which CPU this is. $productName is built for x64 and arm64 Windows." }
        if ($osArch -eq 'AMD64' -or $osArch -eq 'X64') { $arch = 'x64' }
        elseif ($osArch -eq 'ARM64') { $arch = 'arm64' }
        else { throw "Unsupported CPU architecture: $osArch. $productName is built for x64 and arm64 Windows." }
        $asset = "$command-windows-$arch.zip"
        Write-Host "Detected windows-$arch."

        $ctx.Tmp = Join-Path ([IO.Path]::GetTempPath()) "$command-install-$pid_"
        Remove-Quietly $ctx.Tmp
        [void](New-Item -ItemType Directory -Force -Path $ctx.Tmp)

        Write-Step 2 'Finding the version to install'
        if (-not $explicit) {
            $releaseUrl = "$baseUrl/latest/download/release.json"
            $status = Save-Url $releaseUrl (Join-Path $ctx.Tmp 'release.json') $null
            if ($status -ne 0) { Stop-Download $status $releaseUrl $false '' }
            try {
                $Version = [string]([IO.File]::ReadAllText((Join-Path $ctx.Tmp 'release.json')) | ConvertFrom-Json).version
            } catch {
                $Version = ''
            }
            if (-not $Version) { throw "Could not read the latest version from $releaseUrl. Nothing was installed." }
        }
        if ($Version.StartsWith('v')) { $Version = $Version.Substring(1) }
        if ($Version -notmatch '^[0-9A-Za-z][0-9A-Za-z._+-]*$') { throw "Not a valid version: $Version" }
        Write-Host "Installing $productName $Version."

        Write-Step 3 "Downloading and verifying $asset"
        $releaseDirUrl = "$baseUrl/download/v$Version"
        $sumsUrl = "$releaseDirUrl/SHA256SUMS"
        $assetUrl = "$releaseDirUrl/$asset"
        $sumsFile = Join-Path $ctx.Tmp 'SHA256SUMS'
        $status = Save-Url $sumsUrl $sumsFile $null
        if ($status -ne 0) { Stop-Download $status $sumsUrl $explicit $Version }
        $expected = ''
        foreach ($line in [IO.File]::ReadAllLines($sumsFile)) {
            $parts = $line.Trim() -split '\s+'
            if ($parts.Length -ge 2 -and $parts[1].TrimStart('*') -eq $asset) { $expected = $parts[0].ToLower(); break }
        }
        if (-not $expected) { throw "Version $Version has no build for windows-$arch ($asset is not listed in SHA256SUMS). Nothing was installed." }
        $zip = Join-Path $ctx.Tmp $asset
        $status = Save-Url $assetUrl $zip $null
        if ($status -ne 0) { Stop-Download $status $assetUrl $explicit $Version }
        if ((Get-FileSha256 $zip) -ne $expected) { throw "Checksum check failed for $asset. Nothing was installed. Run the installer again. If it fails again, do not use the download and report it at https://github.com/MetalHexx/rad-agent/issues." }
        Write-Host 'Checksum verified.'

        Write-Step 4 'Installing'
        Assert-Writable $root 'RAD_AGENT_INSTALL_DIR'
        Assert-Writable (Join-Path $root 'bin') 'RAD_AGENT_INSTALL_DIR'
        $versionsDir = Join-Path $root 'versions'
        $versionDir = Join-Path $versionsDir $Version
        [void](New-Item -ItemType Directory -Force -Path $versionsDir)

        $reuse = $false
        if (Test-Path -LiteralPath $versionDir) {
            if (-not $Force -and (Test-Build $versionDir $Version $true)) {
                $reuse = $true
                Write-Host "$productName $Version is already installed; keeping it."
            } elseif (-not $Force) {
                Write-Host "The existing $Version folder is damaged; replacing it."
            }
        }

        if (-not $reuse) {
            $partial = Join-Path $versionsDir ".$Version.partial.$pid_"
            $ctx.Partial = $partial
            Remove-Quietly $partial
            [void](New-Item -ItemType Directory -Force -Path $partial)
            try {
                Expand-Build $zip $partial
            } catch {
                throw "Could not unpack $asset. Nothing was installed."
            }
            if (-not (Test-Build $partial $Version $false)) { throw "$asset does not contain a valid $productName $Version build. Nothing was installed." }
            $nodeStarts = $false
            try {
                $null = & (Join-Path $partial 'node\node.exe') --version 2>$null
                $nodeStarts = ($LASTEXITCODE -eq 0)
            } catch {}
            if (-not $nodeStarts) { throw "The bundled Node could not start on this machine. Antivirus software may have blocked it; allow $partial and run this again. Nothing was installed." }
            $oldDir = ''
            if (Test-Path -LiteralPath $versionDir) {
                $oldDir = Join-Path $versionsDir ".$Version.old.$pid_"
                Remove-Quietly $oldDir
                try {
                    Move-Item -LiteralPath $versionDir -Destination $oldDir
                } catch {
                    throw "Could not replace $versionDir. Nothing was installed."
                }
            }
            try {
                Move-Item -LiteralPath $partial -Destination $versionDir
            } catch {
                if ($oldDir) { try { Move-Item -LiteralPath $oldDir -Destination $versionDir } catch {} }
                throw "Could not move the new build into $versionDir."
            }
            $ctx.Partial = ''
            if ($oldDir) { Remove-Quietly $oldDir }
        }

        $currentFile = Join-Path $root 'current'
        $previous = ''
        if (Test-Path -LiteralPath $currentFile -PathType Leaf) {
            try { $previous = [IO.File]::ReadAllText($currentFile).Trim() } catch {}
        }
        $currentTmp = Join-Path $root "current.tmp.$pid_"
        [IO.File]::WriteAllText($currentTmp, "$Version`n", (New-Object Text.UTF8Encoding $false))
        Move-Item -LiteralPath $currentTmp -Destination $currentFile -Force

        Write-Shim $root

        if ($previous -and $previous -ne $Version) {
            foreach ($entry in @(Get-ChildItem -LiteralPath $versionsDir -Directory)) {
                if ($entry.Name.StartsWith('.') -or $entry.Name -eq $Version -or $entry.Name -eq $previous) { continue }
                Retire-Folder $entry.FullName (Join-Path $versionsDir ".$($entry.Name).old.$pid_")
            }
        }
        foreach ($entry in @(Get-ChildItem -LiteralPath $versionsDir -Directory -Force)) {
            if ($entry.Name -like '.*.old.*' -or $entry.Name -like '.*.partial.*') { Remove-Quietly $entry.FullName }
        }
        Write-Host "Installed to $root."

        $binDir = Join-Path $root 'bin'
        $shimPath = Join-Path $binDir "$command.cmd"

        Write-Step 5 'Setting up your PATH'
        if ($modifyPath) {
            Sync-UserPath $binDir
        } else {
            Write-Host "To run $command from anywhere, add $binDir to your user PATH."
        }

        Write-Step 6 'Checking for Git Bash'
        $gitBash = Find-GitBash $root
        if ($gitBash) {
            Write-Host 'Git Bash was found.'
        } else {
            Write-Host "$productName runs shell commands through Git Bash, which comes with Git for Windows. It was not found on this computer."
            $install = $false
            if ($gitMode -eq 'yes') {
                $install = $true
            } elseif ($gitMode -eq 'ask' -and (Test-Interactive)) {
                $install = Read-YesNo 'Install Git for Windows now (no admin needed)? [Y/n] '
            }
            $installed = $false
            if ($install) { $installed = Install-PortableGit $root $arch $ctx.Tmp }
            if (-not $installed) {
                Write-Host "$productName is installed, but Git for Windows is required for shell commands. Install it with:"
                Write-Host "  $gitInstallCommand"
            }
        }

        $piVersion = ''
        try { $piVersion = [string]([IO.File]::ReadAllText((Join-Path $versionDir 'build.json')) | ConvertFrom-Json).pi } catch {}
        Write-Host ''
        Write-Host "Done. $productName $Version (pi $piVersion) is installed."
        Write-Host "Start it with: $command"
        Write-Host "If your terminal does not find it yet, open a new one, or run: & `"$shimPath`""
        Write-Host "To remove it, delete $root and remove $binDir from your user PATH."
        Write-Host "Your settings and data in $(Join-Path $env:USERPROFILE $stateDirName) are kept; delete that folder too only if you want them gone."

        $global:LASTEXITCODE = 0
        if ($offerStart -and (Test-Interactive)) {
            if (Read-YesNo "Start $productName now? [Y/n] ") {
                & $shimPath
                $global:LASTEXITCODE = 0
            }
        }
    } catch {
        Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
        $global:LASTEXITCODE = 1
    } finally {
        if ($ctx.Partial) { Remove-Quietly $ctx.Partial }
        if ($ctx.PartialGit) { Remove-Quietly $ctx.PartialGit }
        if ($ctx.Tmp) { Remove-Quietly $ctx.Tmp }
    }
    return
}

Install-RadAgent -Version $Version -Force:$Force -NoStart:$NoStart -NoModifyPath:$NoModifyPath -InstallGit $InstallGit
if ($PSCommandPath) { exit $global:LASTEXITCODE }
