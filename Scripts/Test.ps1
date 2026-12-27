<#
	.SYNOPSIS
	Check the Firefox package with the Mozilla linter and test the extension in Chrome, Firefox and Firefox ESR

	.DESCRIPTION
	Run build.ps1 first. Needs Node.js.
	The latest browsers are downloaded to the browsers folder. Delete the folder to update them.

	.EXAMPLE
	.\Scripts\Test.ps1
#>
#Requires -Version 7.4
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Root = Split-Path -Path $PSScriptRoot
$Browsers = Join-Path -Path $Root -ChildPath "browsers"

# Get the latest addons-linter, the same one addons.mozilla.org checks packages with
# https://github.com/mozilla/addons-linter
npx --yes addons-linter@latest (Get-Item -Path "$Root\dist\*-firefox-store.zip").FullName
if ($LASTEXITCODE -ne 0)
{
	throw "The Mozilla linter has found errors"
}

New-Item -Path $Browsers -ItemType Directory -Force | Out-Null

# Chrome for Testing: the regular Chrome does not load extensions from the command line
# https://github.com/GoogleChromeLabs/chrome-for-testing
if (-not (Test-Path -Path "$Browsers\chrome-win64\chrome.exe"))
{
	$Parameters = @{
		Uri             = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json"
		UseBasicParsing = $true
	}
	$Url = ((Invoke-RestMethod @Parameters).channels.Stable.downloads.chrome | Where-Object -FilterScript {$_.platform -eq "win64"}).url

	Invoke-WebRequest -Uri $Url -OutFile "$Browsers\chrome.zip" -UseBasicParsing
	Expand-Archive -Path "$Browsers\chrome.zip" -DestinationPath $Browsers -Force
	Remove-Item -Path "$Browsers\chrome.zip"
}

# https://archive.mozilla.org/pub/firefox/releases/
foreach ($Product in "firefox", "firefox-esr")
{
	if (-not (Test-Path -Path "$Browsers\$Product\core\firefox.exe"))
	{
		$Parameters = @{
			Uri             = "https://download.mozilla.org/?product=$Product-latest-ssl&os=win64&lang=en-US"
			OutFile         = "$Browsers\$Product.exe"
			UseBasicParsing = $true
		}
		Invoke-WebRequest @Parameters

		# Unpack without installing. The path is relative because the installer does not accept quotes in it
		Start-Process -FilePath "$Browsers\$Product.exe" -ArgumentList "/ExtractDir=$Product" -WorkingDirectory $Browsers -Wait
		if (-not (Test-Path -Path "$Browsers\$Product\core\firefox.exe"))
		{
			throw "$Product was not unpacked"
		}
		Remove-Item -Path "$Browsers\$Product.exe"
	}
}

$Tests = @(
	@{Name = "Chrome";      Kind = "chrome";  Path = "$Browsers\chrome-win64\chrome.exe"}
	@{Name = "Firefox";     Kind = "firefox"; Path = "$Browsers\firefox\core\firefox.exe"}
	@{Name = "Firefox ESR"; Kind = "firefox"; Path = "$Browsers\firefox-esr\core\firefox.exe"}
)
$Results = $Tests | ForEach-Object -Parallel {
	$Log = pwsh -NoProfile -File "$using:Root\tests\Run.ps1" -Kind $_.Kind -Path $_.Path 2>&1
	[PSCustomObject]@{
		Name   = $_.Name
		Passed = $LASTEXITCODE -eq 0
		Log    = $Log -join "`n"
	}
}

foreach ($Result in $Results)
{
	Write-Verbose -Message "$($Result.Name)`n$($Result.Log)" -Verbose
}

$Failed = @($Results | Where-Object -FilterScript {-not $_.Passed})
if ($Failed)
{
	throw "Tests have failed in $($Failed.Name -join ", ")"
}
