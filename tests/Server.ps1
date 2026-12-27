<#
	.SYNOPSIS
	Local test site and stand-ins for Google and DeepL: words come back in upper case

	.DESCRIPTION
	Runs in a thread of its own, see Run.ps1. Requests are kept in $Site.Requests.

	.LINK
	https://docs.cloud.google.com/translate/docs/reference/rest/v2/translate

	.LINK
	https://developers.deepl.com/api-reference/translate
#>
#Requires -Version 7.4
param
(
	# Synchronized hashtable: Listener, Requests, Errors, Limited, Refused, Folder
	[Parameter(Mandatory = $true)]
	[hashtable]
	$Site
)

$ErrorActionPreference = "Stop"

$Pages = @{
	"/frame.html"  = "<!doctype html><title>f</title><p id=f>Text in a frame</p>"
	"/second.html" = "<!doctype html><html lang=en><title>Second title</title><p id=second>Second page text"
	"/empty.html"  = "<!doctype html><html lang=en><title>Empty</title><p>Nothing special"
}

function Get-Language
{
	param ([string]$Text)

	$Text = $Text -replace "<[^>]*>"
	if ($Text -cmatch "[а-я]") {"ru"} elseif ($Text -cmatch "[\u4e00-\u9fff]") {"zh-CN"} else {"en"}
}

function ConvertTo-Translation
{
	param ([string]$Html)

	if ($Html.Contains("LOSTMARKERS") -and $Html.Contains("<a"))
	{
		return ($Html -replace "<[^>]*>").ToUpperInvariant()
	}

	# A service that is out of order
	if ($Html.Contains("Emptyanswer"))
	{
		return ""
	}

	# Tags and entities stay as they are
	$Html -replace "(<[^>]*>|&\w+;)|([^<&]+)", {$_.Groups[1].Success ? $_.Value : $_.Value.ToUpperInvariant()}
}

function Send-Reply
{
	param
	(
		[int]$Status,
		[string]$Body,
		[string]$Type = "text/html; charset=utf-8"
	)

	$Bytes = [Text.Encoding]::UTF8.GetBytes($Body)
	$Response = $Context.Response
	$Response.StatusCode = $Status
	$Response.ContentType = $Type
	$Response.ContentLength64 = $Bytes.Length
	$Response.Headers.Add("Access-Control-Allow-Origin", "*")
	$Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
	$Response.Close()
}

function Send-Json
{
	param
	(
		[int]$Status,
		[object]$Value
	)

	Send-Reply -Status $Status -Body (ConvertTo-Json -InputObject $Value -Depth 10 -Compress) -Type "application/json"
}

function Send-Page
{
	if ($Path -eq "/page.html")
	{
		Send-Reply -Status 200 -Body ([IO.File]::ReadAllText("$($Site.Folder)\page.html"))
	}
	elseif ($Path -match "^/(?:fresh|slow)-(.+)\.html$")
	{
		if ($Path.StartsWith("/slow-"))
		{
			# The previous page stays in the tab in the meantime
			Start-Sleep -Milliseconds 500
		}

		# Text that no cache has seen
		Send-Reply -Status 200 -Body "<!doctype html><html lang=en><title>Fresh $($Matches[1])</title><p id=heading>Fresh text about $($Matches[1])"
	}
	elseif ($Pages.ContainsKey($Path))
	{
		Send-Reply -Status 200 -Body $Pages[$Path]
	}
	else
	{
		Send-Reply -Status 404
	}
}

# Google Translate without a key
function Send-Google
{
	param ([string[]]$Texts)

	if ($Site.Limited -gt 0)
	{
		$Site.Limited--
		return Send-Reply -Status 429 -Body "<html>Sorry...</html>"
	}
	if ($Context.Request.QueryString["client"] -cin $Site.Refused.Split(" "))
	{
		return Send-Reply -Status 403 -Body "<html><title>Error 403 (Forbidden)!!1</title></html>"
	}

	$Auto = $Context.Request.QueryString["sl"] -eq "auto"
	# A list keeps its shape even with a single text
	$Answer = [Collections.Generic.List[object]]::new()
	foreach ($Text in $Texts)
	{
		$Translation = ConvertTo-Translation -Html $Text
		$Answer.Add($Auto ? @($Translation, (Get-Language -Text $Text)) : $Translation)
	}
	Send-Json -Status 200 -Value $Answer
}

function Send-Cloud
{
	if ($Context.Request.Headers["x-goog-api-key"] -cne "good")
	{
		return Send-Json -Status 400 -Value @{error = @{code = 400; message = "API key not valid."; status = "INVALID_ARGUMENT"}}
	}

	$Translations = foreach ($Text in $Data.q)
	{
		$Translation = @{translatedText = ConvertTo-Translation -Html $Text}
		if (-not $Data.ContainsKey("source"))
		{
			$Translation.detectedSourceLanguage = Get-Language -Text $Text
		}
		$Translation
	}
	Send-Json -Status 200 -Value @{data = @{translations = @($Translations)}}
}

function Send-DeepL
{
	$Key = "$($Context.Request.Headers["authorization"])" -creplace "^DeepL-Auth-Key "

	# Keys of the free plan end with :fx and work only on the free host
	if ($Key -cnotin "good:fx", "good", "empty:fx" -or $Key.EndsWith(":fx") -ne ($Path -ceq "/v2/translate"))
	{
		return Send-Json -Status 403 -Value @{message = "Authentication failed, provided API key is invalid."}
	}
	if ($Key -ceq "empty:fx")
	{
		return Send-Json -Status 456 -Value @{message = "Quota Exceeded"}
	}
	if ($Data.target_lang -cnotin "RU", "EN-US", "ES", "ZH-HANT")
	{
		return Send-Json -Status 400 -Value @{message = "Value for 'target_lang' not supported."}
	}
	if (@($Data.text).Count -gt 50 -or $Data.tag_handling -cne "html")
	{
		return Send-Json -Status 400 -Value @{message = "Bad request"}
	}

	$Translations = foreach ($Text in $Data.text)
	{
		@{
			detected_source_language = (Get-Language -Text $Text).Substring(0, 2).ToUpperInvariant()
			text                     = ConvertTo-Translation -Html $Text
		}
	}
	Send-Json -Status 200 -Value @{translations = @($Translations)}
}

while ($Site.Listener.IsListening)
{
	try
	{
		$Context = $Site.Listener.GetContext()
	}
	catch
	{
		# The listener is stopped
		break
	}

	try
	{
		$Path = $Context.Request.Url.AbsolutePath
		if ($Context.Request.HttpMethod -eq "GET")
		{
			Send-Page
			continue
		}
		if ($Context.Request.HttpMethod -ne "POST")
		{
			Send-Reply -Status 501
			continue
		}

		$Body = [IO.StreamReader]::new($Context.Request.InputStream, [Text.Encoding]::UTF8).ReadToEnd()
		$Headers = @{}
		foreach ($Name in $Context.Request.Headers.AllKeys)
		{
			$Headers[$Name] = $Context.Request.Headers[$Name]
		}

		$Data = $null
		if ($Path -ceq "/translate_a/t")
		{
			$Texts = @($Body.Split("&") | ForEach-Object -Process {[Net.WebUtility]::UrlDecode($_.Split("=", 2)[1])})
		}
		else
		{
			$Data = $Body | ConvertFrom-Json -AsHashtable
			$Texts = @($Data.ContainsKey("q") ? $Data.q : $Data.text)
		}

		$Site.Requests.Enqueue([PSCustomObject]@{
			Path    = $Path
			Client  = $Context.Request.QueryString["client"]
			Texts   = $Texts
			Data    = $Data
			Headers = $Headers
		})

		switch -CaseSensitive ($Path)
		{
			"/translate_a/t"         {Send-Google -Texts $Texts}
			"/language/translate/v2" {Send-Cloud}
			default                  {Send-DeepL}
		}
	}
	catch [Net.HttpListenerException]
	{
		# The page was closed before it got the answer
	}
	catch
	{
		$Site.Errors.Enqueue("$($Path): $_ $($_.ScriptStackTrace)")
		$Context.Response.Abort()
	}
}
