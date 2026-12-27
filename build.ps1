<#
	.SYNOPSIS
	Build the extension packages for Firefox and Chrome

	.DESCRIPTION
	Copies src and the manifest of each browser to dist\<browser> and packs it:
	dist\sophia-translator-<version>-<browser>-store.zip has manifest.json at the top, as the stores require,
	dist\sophia-translator-<version>-chrome.zip holds a folder of the same name, to unpack and load by hand.
	Firefox loads the store package as it is, so it needs no other one.
	The code is not minified or transpiled, so the packages contain the sources as they are.

	.EXAMPLE
	.\build.ps1
#>
#Requires -Version 7.0
$ErrorActionPreference = "Stop"
$Dist = Join-Path $PSScriptRoot "dist"

$Versions = foreach ($Browser in "firefox", "chrome")
{
	(Get-Content (Join-Path $PSScriptRoot "manifests\$Browser.json") -Raw | ConvertFrom-Json).version
}
if ($Versions[0] -ne $Versions[1])
{
	throw "Manifest versions differ: firefox $($Versions[0]), chrome $($Versions[1])"
}

# A translation must not lose a $placeholder$ or exceed the limits of the stores
$Limits = @{ extName = 50; extDescription = 132 }
$English = Get-Content (Join-Path $PSScriptRoot "src\_locales\en\messages.json") -Raw | ConvertFrom-Json -AsHashtable
$Problems = foreach ($File in Get-ChildItem (Join-Path $PSScriptRoot "src\_locales\*\messages.json"))
{
	$Language = $File.Directory.Name
	$Messages = Get-Content $File -Raw | ConvertFrom-Json -AsHashtable
	foreach ($Key in $Messages.Keys)
	{
		$Message = $Messages[$Key].message
		if (-not $English.ContainsKey($Key))
		{
			"${Language}: $Key does not exist in English"
			continue
		}
		foreach ($Placeholder in $English[$Key].placeholders.Keys)
		{
			if (-not $Message.Contains("`$$Placeholder`$") -or -not $Messages[$Key].placeholders.$Placeholder)
			{
				"${Language}: $Key has lost `$$Placeholder`$"
			}
		}
		if ($Limits[$Key] -and $Message.Length -gt $Limits[$Key])
		{
			"${Language}: $Key is $($Message.Length) characters long, the limit is $($Limits[$Key])"
		}
	}
}
if ($Problems)
{
	throw "Check the translations:`n$($Problems -join "`n")"
}

# Packages of other versions would be sent to the stores along with the new ones
Remove-Item (Join-Path $Dist "sophia-translator-*.zip") -ErrorAction Ignore

foreach ($Browser in "firefox", "chrome")
{
	$Folder = Join-Path $Dist $Browser
	if (Test-Path $Folder)
	{
		Remove-Item $Folder -Recurse -Force
	}
	New-Item $Folder -ItemType Directory -Force | Out-Null
	Copy-Item (Join-Path $PSScriptRoot "src\*") $Folder -Recurse -Exclude "*.svg"
	Copy-Item (Join-Path $PSScriptRoot "manifests\$Browser.json") (Join-Path $Folder "manifest.json")
	Copy-Item (Join-Path $PSScriptRoot "LICENSE") $Folder

	$Name = "sophia-translator-$($Versions[0])-$Browser"

	# For the stores: manifest.json at the top
	$Package = Join-Path $Dist "$Name-store.zip"
	[System.IO.Compression.ZipFile]::CreateFromDirectory($Folder, $Package)
	Write-Output $Package

	# Firefox loads the package above as it is, Chrome only a folder
	if ($Browser -ne "chrome")
	{
		continue
	}

	# For people: everything in a folder, so that unpacking does not scatter the files
	$Package = Join-Path $Dist "$Name.zip"
	$Archive = [System.IO.Compression.ZipFile]::Open($Package, "Create")
	try
	{
		foreach ($File in Get-ChildItem $Folder -Recurse -File)
		{
			$Entry = "$Name/" + [System.IO.Path]::GetRelativePath($Folder, $File.FullName).Replace("\", "/")
			[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Archive, $File.FullName, $Entry) | Out-Null
		}
	}
	finally
	{
		$Archive.Dispose()
	}
	Write-Output $Package
}
