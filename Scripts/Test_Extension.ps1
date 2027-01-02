<#
	.SYNOPSIS
	Test the extension in the latest Chrome, Firefox and Firefox ESR and in the oldest versions it supports

	.DESCRIPTION
	Run build.ps1 first.
	The browsers are downloaded to the browsers folder. Delete the folder to update the latest ones.
	The oldest versions are those the manifests name, so they follow the manifests by themselves.

	.EXAMPLE
	.\Scripts\Test_Extension.ps1
#>
#Requires -Version 7.4
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Root = Split-Path -Path $PSScriptRoot
$Browsers = Join-Path -Path $Root -ChildPath "browsers"

New-Item -Path $Browsers -ItemType Directory -Force | Out-Null

# The oldest versions the extension installs on
$Chrome = (Get-Content -Path "$Root\manifests\chrome.json" -Raw | ConvertFrom-Json).minimum_chrome_version.Split(".")[0]
$Firefox = (Get-Content -Path "$Root\manifests\firefox.json" -Raw | ConvertFrom-Json).browser_specific_settings.gecko.strict_min_version

# Chrome for Testing: the regular Chrome does not load extensions from the command line
# https://github.com/GoogleChromeLabs/chrome-for-testing
if (-not (Test-Path -Path "$Browsers\chrome-win64\chrome.exe"))
{
	$Parameters = @{
		Uri             = "https://raw.githubusercontent.com/GoogleChromeLabs/chrome-for-testing/refs/heads/main/data/last-known-good-versions-with-downloads.json"
		UseBasicParsing = $true
	}
	$Url = ((Invoke-RestMethod @Parameters).channels.Stable.downloads.chrome | Where-Object -FilterScript {$_.platform -eq "win64"}).url

	Invoke-WebRequest -Uri $Url -OutFile "$Browsers\chrome.zip" -UseBasicParsing
	Expand-Archive -Path "$Browsers\chrome.zip" -DestinationPath $Browsers -Force
	Remove-Item -Path "$Browsers\chrome.zip"
}

# The last build of the oldest Chrome
if (-not (Test-Path -Path "$Browsers\chrome-$Chrome\chrome-win64\chrome.exe"))
{
	$Parameters = @{
		Uri             = "https://raw.githubusercontent.com/GoogleChromeLabs/chrome-for-testing/refs/heads/main/data/latest-versions-per-milestone-with-downloads.json"
		UseBasicParsing = $true
	}
	$Url = ((Invoke-RestMethod @Parameters).milestones.$Chrome.downloads.chrome | Where-Object -FilterScript {$_.platform -eq "win64"}).url
	if (-not $Url)
	{
		throw "There is no Chrome for Testing $Chrome"
	}

	Invoke-WebRequest -Uri $Url -OutFile "$Browsers\chrome.zip" -UseBasicParsing
	Expand-Archive -Path "$Browsers\chrome.zip" -DestinationPath "$Browsers\chrome-$Chrome" -Force
	Remove-Item -Path "$Browsers\chrome.zip"
}

# Folders and what is downloaded to them
# https://archive.mozilla.org/pub/firefox/releases/
$Products = [ordered]@{
	"firefox"          = "firefox-latest-ssl"
	"firefox-esr"      = "firefox-esr-latest-ssl"
	"firefox-$Firefox" = "firefox-$Firefox-ssl"
}
foreach ($Product in $Products.Keys)
{
	if (-not (Test-Path -Path "$Browsers\$Product\core\firefox.exe"))
	{
		$Parameters = @{
			Uri             = "https://download.mozilla.org/?product=$($Products[$Product])&os=win64&lang=en-US"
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
	@{Name = "Chrome";            Kind = "chrome";  Path = "$Browsers\chrome-win64\chrome.exe"}
	@{Name = "Chrome $Chrome";    Kind = "chrome";  Path = "$Browsers\chrome-$Chrome\chrome-win64\chrome.exe"}
	@{Name = "Firefox";           Kind = "firefox"; Path = "$Browsers\firefox\core\firefox.exe"}
	@{Name = "Firefox $Firefox";  Kind = "firefox"; Path = "$Browsers\firefox-$Firefox\core\firefox.exe"}
	@{Name = "Firefox ESR";       Kind = "firefox"; Path = "$Browsers\firefox-esr\core\firefox.exe"}
)
# Three at a time: a GitHub runner has four processors
$Results = $Tests | ForEach-Object -ThrottleLimit 3 -Parallel {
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
