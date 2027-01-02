<#
	.SYNOPSIS
	Write the version of the release to both manifests

	.DESCRIPTION
	Build calls it with the release tag, so the number is typed once, when the release is started.
	The stores refuse a version that is not higher than the one they have, so a lower number stops here.
	The same number is left as it is: Build can be run again after a failure.

	.EXAMPLE
	.\Scripts\Set_Version.ps1 -Version 1.0.1
#>
#Requires -Version 7.4
param
(
	[Parameter(Mandatory = $true)]
	[string]
	$Version
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Path $PSScriptRoot

# Three numbers without leading zeros: both stores take it, and it sorts as a version
if ($Version -notmatch "^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$")
{
	throw "The version must look like 1.0.1, and it is $Version"
}

$Pattern = '(?m)^(?<Start>\s*"version":\s*")(?<Number>[^"]+)(?<End>")'
foreach ($Browser in "firefox", "chrome")
{
	$Path = "$Root\manifests\$Browser.json"
	# The file is written back as it was read, so only the number changes
	$Text = [IO.File]::ReadAllText($Path)
	$Current = [regex]::Match($Text, $Pattern).Groups["Number"].Value
	if (-not $Current)
	{
		throw "The version is not found in manifests\$Browser.json"
	}
	if ([version]$Version -lt [version]$Current)
	{
		throw "The version $Version is lower than $Current in manifests\$Browser.json"
	}

	if ($Version -ne $Current)
	{
		$Text = ([regex]$Pattern).Replace($Text, "`${Start}$Version`${End}", 1)
		[IO.File]::WriteAllText($Path, $Text)
	}

	Write-Verbose -Message "manifests\$Browser.json: $Current -> $Version" -Verbose
}
