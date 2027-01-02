<#
	.SYNOPSIS
	Check that Google Translate still answers the extension without a key

	.DESCRIPTION
	The tests talk to a stand-in, so they would not notice Google changing or closing the address.
	Here the real address gets the same request as in src\background\services.js, and the answer is read the same way.

	Google limits requests from some addresses. A limit says nothing about the extension, so after a few attempts
	it ends with a warning and not with an error.

	.EXAMPLE
	.\Scripts\Check_Google_Translate.ps1
#>
#Requires -Version 7.4
$ErrorActionPreference = "Stop"
$Root = Split-Path -Path $PSScriptRoot

# The address and the name of the client are taken from the extension, so the check follows the code
$Services = Get-Content -Path "$Root\src\background\services.js" -Raw
if ($Services -notmatch 'FREE_URL = "(?<Url>https://[^"]+)"' -or $Services -notmatch 'client: "(?<Client>\w+)"')
{
	throw "The address of Google Translate is not found in src\background\services.js"
}
$Url    = [regex]::Match($Services, 'FREE_URL = "(?<Url>https://[^"]+)"').Groups["Url"].Value
$Client = [regex]::Match($Services, 'client: "(?<Client>\w+)"').Groups["Client"].Value

# A sentence cut by tags, as the extension sends it, and a plain one
$Texts = "<a i=0>The</a> <a i=1>quick brown</a> fox", "Good morning"
$Body  = ($Texts | ForEach-Object -Process {"q=$([uri]::EscapeDataString($_))"}) -join "&"

function Get-Translation
{
	param
	(
		[string]
		$Source
	)

	$Parameters = @{
		Uri                = "$($Url)?client=$Client&sl=$Source&tl=ru&format=html"
		Method             = "Post"
		Body               = $Body
		ContentType        = "application/x-www-form-urlencoded"
		TimeoutSec         = 20
		SkipHttpErrorCheck = $true
		UseBasicParsing    = $true
	}
	$Response = Invoke-WebRequest @Parameters

	try
	{
		$Data = $Response.Content | ConvertFrom-Json -NoEnumerate
	}
	catch
	{
		$Data = $null
	}

	# The extension takes both for a limit: 429, and a page with a CAPTCHA instead of JSON
	if ($Response.StatusCode -eq 429 -or ($Response.StatusCode -eq 200 -and $null -eq $Data))
	{
		return "limited"
	}
	if ($Response.StatusCode -ge 500)
	{
		return "HTTP $($Response.StatusCode)"
	}
	if ($Response.StatusCode -ne 200)
	{
		throw "Google has refused the request: HTTP $($Response.StatusCode). The extension shows this as 'unavailable'"
	}

	# With automatic detection every entry is [text, language], otherwise it is just the text
	if ($Data -isnot [array] -or $Data.Count -ne $Texts.Count)
	{
		throw "Unexpected answer for sl=$($Source): $($Response.Content)"
	}
	$Index = 0
	foreach ($Entry in $Data)
	{
		if ($Source -eq "auto")
		{
			if ($Entry -isnot [array] -or $Entry.Count -lt 2 -or $Entry[1] -cne "en")
			{
				throw "The detected language is not in the answer for sl=auto: $($Response.Content)"
			}
			$Entry = $Entry[0]
		}
		if ($Entry -isnot [string] -or $Entry -notmatch "\p{IsCyrillic}")
		{
			throw "No translation in the answer for sl=$($Source): $($Response.Content)"
		}
		if ($Index -eq 0 -and ($Entry -notmatch "<a i=0>.+</a>" -or $Entry -notmatch "<a i=1>.+</a>"))
		{
			throw "The tags that mark the parts of a sentence are lost for sl=$($Source): $($Response.Content)"
		}
		$Index++
	}

	"ok"
}

foreach ($Source in "auto", "en")
{
	$Result = $null
	foreach ($Attempt in 1..4)
	{
		$Result = Get-Translation -Source $Source
		if ($Result -eq "ok")
		{
			break
		}
		Start-Sleep -Seconds (15 * $Attempt)
	}

	if ($Result -eq "limited")
	{
		$Message = "Google limits requests from this address, so nothing is known about the extension. Run the check again later."
		Write-Warning -Message $Message
		if ($env:GITHUB_ACTIONS)
		{
			# Shown on the page of the run, which stays green
			Write-Output -InputObject "::warning title=Google Translate::$Message"
		}

		return
	}
	if ($Result -ne "ok")
	{
		throw "Google Translate does not answer: $Result"
	}
}

Write-Verbose -Message "Google Translate answers the extension as expected" -Verbose
