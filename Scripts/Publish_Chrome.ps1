<#
	.SYNOPSIS
	Send dist\*-chrome-store.zip to the Chrome Web Store as a new version

	.DESCRIPTION
	The first version has to be submitted by hand.
	CHROME_SERVICE_ACCOUNT is the JSON key file of a service account: https://developer.chrome.com/docs/webstore/service-accounts

	.LINK
	https://developer.chrome.com/docs/webstore/using-api
#>
#Requires -Version 7.4
$ErrorActionPreference = "Stop"

if (-not $env:CHROME_PUBLISHER_ID -or -not $env:CHROME_ITEM_ID -or -not $env:CHROME_SERVICE_ACCOUNT)
{
	throw "Add the CHROME_PUBLISHER_ID, CHROME_ITEM_ID and CHROME_SERVICE_ACCOUNT secrets"
}

$API     = "https://chromewebstore.googleapis.com"
$Root    = Split-Path -Path $PSScriptRoot
$Package = Get-Item -Path "$Root\dist\*-chrome-store.zip"
$Item    = "publishers/$env:CHROME_PUBLISHER_ID/items/$env:CHROME_ITEM_ID"
$Account = $env:CHROME_SERVICE_ACCOUNT | ConvertFrom-Json

function ConvertTo-Base64Url
{
	param
	(
		[byte[]]
		$Bytes
	)

	[Convert]::ToBase64String($Bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

# Exchange the key of the service account for an access token
# https://developers.google.com/identity/protocols/oauth2/service-account#httprest
$Now    = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$Header = @{alg = "RS256"; typ = "JWT"} | ConvertTo-Json -Compress
$Claims = @{
	iss   = $Account.client_email
	scope = "https://www.googleapis.com/auth/chromewebstore"
	aud   = $Account.token_uri
	iat   = $Now
	exp   = $Now + 1800
} | ConvertTo-Json -Compress
$Text   = "$(ConvertTo-Base64Url -Bytes ([Text.Encoding]::UTF8.GetBytes($Header))).$(ConvertTo-Base64Url -Bytes ([Text.Encoding]::UTF8.GetBytes($Claims)))"

$RSA = [Security.Cryptography.RSA]::Create()
$RSA.ImportFromPem($Account.private_key)
$Sign = $RSA.SignData([Text.Encoding]::UTF8.GetBytes($Text), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)

$Parameters = @{
	Uri    = $Account.token_uri
	Method = "Post"
	Body   = @{
		grant_type = "urn:ietf:params:oauth:grant-type:jwt-bearer"
		assertion  = "$Text.$(ConvertTo-Base64Url -Bytes $Sign)"
	}
}
$Headers = @{Authorization = "Bearer $((Invoke-RestMethod @Parameters).access_token)"}

$Parameters = @{
	Uri         = "$API/upload/v2/${Item}:upload"
	Method      = "Post"
	Headers     = $Headers
	ContentType = "application/zip"
	InFile      = $Package
}
$State = (Invoke-RestMethod @Parameters).uploadState

# Wait until the package is processed
$Deadline = (Get-Date).AddMinutes(10)
while ($State -eq "IN_PROGRESS")
{
	if ((Get-Date) -gt $Deadline)
	{
		throw "Processing took more than 10 minutes"
	}

	Start-Sleep -Seconds 5
	$State = (Invoke-RestMethod -Uri "$API/v2/${Item}:fetchStatus" -Headers $Headers).lastAsyncUploadState
}

if ($State -ne "SUCCEEDED")
{
	throw "The package was not accepted: $State"
}

$Submission = Invoke-RestMethod -Uri "$API/v2/${Item}:publish" -Method Post -Headers $Headers -ContentType "application/json" -Body "{}"

Write-Verbose -Message "The new version is submitted: $($Submission.state)" -Verbose
