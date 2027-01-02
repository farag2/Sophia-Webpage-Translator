<#
	.SYNOPSIS
	Send dist\*-firefox-store.zip to addons.mozilla.org as a new version

	.DESCRIPTION
	The first version has to be submitted by hand.
	AMO_KEY and AMO_SECRET are at https://addons.mozilla.org/developers/addon/api/key/

	.PARAMETER Check
	Only let addons.mozilla.org validate the package, with the linter it checks every upload with.
	No version is created: an upload becomes a version only by a request of its own

	.EXAMPLE
	.\Scripts\Publish_Firefox.ps1 -Check

	.EXAMPLE
	.\Scripts\Publish_Firefox.ps1

	.LINK
	https://mozilla.github.io/addons-server/topics/api/addons.html
#>
#Requires -Version 7.4
param
(
	[switch]
	$Check
)

$ErrorActionPreference = "Stop"

if (-not $env:AMO_KEY -or -not $env:AMO_SECRET)
{
	throw "Add the AMO_KEY and AMO_SECRET secrets"
}

$API     = "https://addons.mozilla.org/api/v5/addons"
$Root    = Split-Path -Path $PSScriptRoot
$Package = Get-Item -Path "$Root\dist\*-firefox-store.zip"
$ID      = (Get-Content -Path "$Root\manifests\firefox.json" -Raw | ConvertFrom-Json).browser_specific_settings.gecko.id

function ConvertTo-Base64Url
{
	param
	(
		[byte[]]
		$Bytes
	)

	[Convert]::ToBase64String($Bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

# Every request needs its own token that lives no longer than 5 minutes
# https://mozilla.github.io/addons-server/topics/api/auth.html
function Get-Header
{
	$Now    = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
	$Header = @{alg = "HS256"; typ = "JWT"} | ConvertTo-Json -Compress
	$Claims = @{iss = $env:AMO_KEY; jti = [guid]::NewGuid().ToString(); iat = $Now; exp = $Now + 240} | ConvertTo-Json -Compress
	$Text   = "$(ConvertTo-Base64Url -Bytes ([Text.Encoding]::UTF8.GetBytes($Header))).$(ConvertTo-Base64Url -Bytes ([Text.Encoding]::UTF8.GetBytes($Claims)))"
	$Sign   = [Security.Cryptography.HMACSHA256]::HashData([Text.Encoding]::UTF8.GetBytes($env:AMO_SECRET), [Text.Encoding]::UTF8.GetBytes($Text))

	@{Authorization = "JWT $Text.$(ConvertTo-Base64Url -Bytes $Sign)"}
}

$Parameters = @{
	Uri     = "$API/upload/"
	Method  = "Post"
	Headers = Get-Header
	Form    = @{
		channel = "listed"
		upload  = $Package
	}
}
$Upload = Invoke-RestMethod @Parameters

# Wait until the package is validated
$Deadline = (Get-Date).AddMinutes(10)
while (-not $Upload.processed)
{
	if ((Get-Date) -gt $Deadline)
	{
		throw "Validation took more than 10 minutes"
	}

	Start-Sleep -Seconds 5
	$Upload = Invoke-RestMethod -Uri "$API/upload/$($Upload.uuid)/" -Headers (Get-Header)
}

if (-not $Upload.valid)
{
	throw "The package did not pass validation: $($Upload.validation | ConvertTo-Json -Depth 10)"
}

if ($Check)
{
	# Warnings do not stop a version, but the reviewer sees them
	foreach ($Message in $Upload.validation.messages)
	{
		Write-Warning -Message "$($Message.type): $($Message.message) $($Message.file)"
	}
	Write-Verbose -Message "The package has passed the validation of addons.mozilla.org" -Verbose

	return
}

$Parameters = @{
	Uri         = "$API/addon/$ID/versions/"
	Method      = "Post"
	Headers     = Get-Header
	ContentType = "application/json"
	Body        = @{upload = $Upload.uuid} | ConvertTo-Json
}
$Version = Invoke-RestMethod @Parameters

Write-Verbose -Message "Version $($Version.version) is submitted" -Verbose
