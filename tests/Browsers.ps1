<#
	.SYNOPSIS
	Drive Chrome and Firefox

	.DESCRIPTION
	Dot-source the file. Start-Browser opens a test page and a page of the extension, then
	Open-Page, Invoke-Page and Invoke-Extension work the same in both browsers.

	.LINK
	https://chromedevtools.github.io/devtools-protocol/

	.LINK
	https://firefox-source-docs.mozilla.org/testing/marionette/
#>
#Requires -Version 7.4

$Browser = @{
	Kind      = $null
	Process   = $null
	Profile   = $null
	# Number of the last command
	ID        = 0
	# Chrome: WebSocket. Firefox: NetworkStream
	Socket    = $null
	# The tab under test and the page of the extension. Chrome: sessions. Firefox: window handles
	Page      = $null
	Extension = $null
	# Chrome: address of the helper extension, see Restart-Extension
	Helper    = $null
}

function Start-BrowserProcess
{
	param
	(
		[string]$Path,
		[string[]]$Arguments
	)

	$Info = [Diagnostics.ProcessStartInfo]::new($Path)
	$Info.RedirectStandardOutput = $true
	$Info.RedirectStandardError = $true
	foreach ($Argument in $Arguments)
	{
		$Info.ArgumentList.Add($Argument)
	}
	$Info.Environment["MOZ_REMOTE_ALLOW_SYSTEM_ACCESS"] = "1"

	$Browser.Process = [Diagnostics.Process]::Start($Info)
	# Read the output and drop it, otherwise the browser stops once the buffer is full
	$Browser.Process.BeginOutputReadLine()
	$Browser.Process.BeginErrorReadLine()
}

#region Chrome
function Invoke-Chrome
{
	param
	(
		[string]$Method,
		[hashtable]$Parameters = @{},
		[string]$Session
	)

	$Browser.ID++
	$Message = @{id = $Browser.ID; method = $Method; params = $Parameters}
	if ($Session)
	{
		$Message.sessionId = $Session
	}

	$Timeout = [Threading.CancellationTokenSource]::new(30000)
	$Bytes = [ArraySegment[byte]][Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Message -Depth 10 -Compress))
	$Browser.Socket.SendAsync($Bytes, "Text", $true, $Timeout.Token).GetAwaiter().GetResult() | Out-Null

	$Buffer = [ArraySegment[byte]][byte[]]::new(65536)
	while ($true)
	{
		$Stream = [IO.MemoryStream]::new()
		do
		{
			$Part = $Browser.Socket.ReceiveAsync($Buffer, $Timeout.Token).GetAwaiter().GetResult()
			$Stream.Write($Buffer.Array, 0, $Part.Count)
		}
		until ($Part.EndOfMessage)

		$Answer = [Text.Encoding]::UTF8.GetString($Stream.ToArray()) | ConvertFrom-Json -AsHashtable
		# Everything else is events
		if ($Answer["id"] -eq $Browser.ID)
		{
			if ($Answer["error"])
			{
				throw "$($Method): $($Answer.error.message)"
			}

			return $Answer.result
		}
	}
}

function Invoke-ChromeScript
{
	param
	(
		[string]$Session,
		[string]$Code
	)

	$Parameters = @{
		expression    = $Code
		awaitPromise  = $true
		returnByValue = $true
	}
	$Result = Invoke-Chrome -Method Runtime.evaluate -Parameters $Parameters -Session $Session
	if ($Result["exceptionDetails"])
	{
		throw ($Result.exceptionDetails | ConvertTo-Json -Depth 10 -Compress)
	}

	$Result.result["value"]
}

function Wait-ChromePage
{
	param
	(
		[string]$Session,
		[string]$Url
	)

	$Deadline = (Get-Date).AddSeconds(10)
	while ((Get-Date) -lt $Deadline)
	{
		try
		{
			if ((Invoke-ChromeScript -Session $Session -Code "document.readyState === 'complete' && location.href") -ceq $Url)
			{
				return
			}
		}
		catch
		{
			# The page is still being replaced
			Write-Debug -Message "$_"
		}
		Start-Sleep -Milliseconds 100
	}

	throw "$Url did not open"
}

function Open-ChromeTab
{
	param ([string]$Url)

	$Target = (Invoke-Chrome -Method Target.createTarget -Parameters @{url = $Url}).targetId
	$Session = (Invoke-Chrome -Method Target.attachToTarget -Parameters @{targetId = $Target; flatten = $true}).sessionId
	Wait-ChromePage -Session $Session -Url $Url
	$Session
}

function Start-Chrome
{
	param
	(
		[string]$Path,
		[string]$Package,
		[string]$Url
	)

	Start-BrowserProcess -Path $Path -Arguments @(
		"--headless=new"
		"--remote-debugging-port=0"
		"--user-data-dir=$($Browser.Profile)"
		"--no-first-run"
		"--no-default-browser-check"
		"--window-size=1280,900"
		"--lang=en-US"
		# Otherwise Chrome started by an administrator restarts itself and loses the profile
		"--do-not-de-elevate"
		"--load-extension=$Package,$PSScriptRoot\helper"
		"--disable-extensions-except=$Package,$PSScriptRoot\helper"
		"about:blank"
	)

	# Chrome writes the port and the address to the file
	$Address = @()
	$Deadline = (Get-Date).AddSeconds(60)
	while ($Address.Count -lt 2)
	{
		if ((Get-Date) -gt $Deadline)
		{
			throw "Chrome did not start"
		}
		Start-Sleep -Milliseconds 100
		$Address = @(Get-Content -Path "$($Browser.Profile)\DevToolsActivePort" -ErrorAction Ignore)
	}

	$Browser.Socket = [Net.WebSockets.ClientWebSocket]::new()
	$Browser.Socket.Options.Proxy = $null
	$Browser.Socket.ConnectAsync("ws://127.0.0.1:$($Address[0])$($Address[1])", [Threading.CancellationToken]::None).GetAwaiter().GetResult() | Out-Null

	$Worker = $null
	$Deadline = (Get-Date).AddSeconds(10)
	while (-not $Worker)
	{
		if ((Get-Date) -gt $Deadline)
		{
			throw "The extension did not start"
		}
		Start-Sleep -Milliseconds 100
		$Worker = (Invoke-Chrome -Method Target.getTargets).targetInfos | Where-Object -FilterScript {$_.type -eq "service_worker" -and $_.url.EndsWith("/background/main.js")} | Select-Object -First 1
	}

	$Helper = (Invoke-Chrome -Method Target.getTargets).targetInfos | Where-Object -FilterScript {$_.url.EndsWith("/worker.js")} | Select-Object -First 1
	$Browser.Helper = $Helper.url -replace "/worker\.js$"
	$Browser.Extension = Open-ChromeTab -Url $Worker.url.Replace("/background/main.js", "/options/options.html")
	$Browser.Page = Open-ChromeTab -Url $Url
}

# Turn the extension off and on, as an update does: the scripts in the pages lose their extension.
# Chrome only. The page of the extension is opened again
function Restart-Extension
{
	$Url = Invoke-ChromeScript -Session $Browser.Extension -Code "location.origin + '/options/options.html'"
	$Targets = (Invoke-Chrome -Method Target.getTargets).targetInfos
	$Page = $Targets | Where-Object -FilterScript {$_.type -eq "page" -and $_.url.StartsWith("http")} | Select-Object -First 1
	$Session = Open-ChromeTab -Url "$($Browser.Helper)/page.html"
	Invoke-ChromeScript -Session $Session -Code "(async () => {
		const { id } = (await chrome.management.getAll()).find((extension) => extension.id !== chrome.runtime.id && extension.optionsUrl);
		await chrome.management.setEnabled(id, false);
		await chrome.management.setEnabled(id, true);
	})()" | Out-Null

	Start-Sleep -Seconds 1
	$Browser.Extension = Open-ChromeTab -Url $Url
	# Text is translated only in the tab the user is looking at
	Invoke-Chrome -Method Target.activateTarget -Parameters @{targetId = $Page.targetId} | Out-Null
}
#endregion Chrome

#region Firefox
# A message is its length in bytes, a colon and JSON
function Read-Firefox
{
	$Size = ""
	while (($Byte = $Browser.Socket.ReadByte()) -ne 58)
	{
		if ($Byte -lt 0)
		{
			throw "Firefox closed the connection"
		}
		$Size += [char]$Byte
	}

	$Bytes = [byte[]]::new([int]$Size)
	$Browser.Socket.ReadExactly($Bytes, 0, $Bytes.Length)
	ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($Bytes)) -AsHashtable -NoEnumerate
}

function Invoke-Firefox
{
	param
	(
		[string]$Command,
		[hashtable]$Parameters = @{}
	)

	$Browser.ID++
	$Bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @(0, $Browser.ID, $Command, $Parameters) -Depth 10 -Compress))
	$Bytes = [Text.Encoding]::ASCII.GetBytes("$($Bytes.Length):") + $Bytes
	$Browser.Socket.Write($Bytes, 0, $Bytes.Length)

	# Type, number of the command, error, result
	$Answer = Read-Firefox
	if ($Answer[2])
	{
		throw "$($Command): $($Answer[2].message)"
	}

	$Result = $Answer[3]
	if ($Result -is [Collections.IDictionary] -and $Result.Contains("value")) {$Result["value"]} else {$Result}
}

# Run the body of an async function in the page, or in the browser itself
function Invoke-FirefoxScript
{
	param
	(
		[string]$Code,
		[ValidateSet("content", "chrome")]
		[string]$Context = "content"
	)

	$Script = "const done = arguments[arguments.length - 1];" +
		"(async () => {$Code})().then(v => done({v}), e => done({e: String(e) + ' ' + (e?.stack || '')}))"

	Invoke-Firefox -Command Marionette:SetContext -Parameters @{value = $Context} | Out-Null
	try
	{
		$Result = Invoke-Firefox -Command WebDriver:ExecuteAsyncScript -Parameters @{script = $Script; args = @(); newSandbox = $false}
	}
	finally
	{
		Invoke-Firefox -Command Marionette:SetContext -Parameters @{value = "content"} | Out-Null
	}

	if ($Result["e"])
	{
		throw $Result["e"]
	}

	$Result["v"]
}

function Switch-FirefoxTab
{
	param ([string]$Handle)

	Invoke-Firefox -Command WebDriver:SwitchToWindow -Parameters @{handle = $Handle; focus = $Handle -eq $Browser.Page} | Out-Null
}

function Start-Firefox
{
	param
	(
		[string]$Path,
		[string]$Package,
		[string]$Url
	)

	# Take a free port
	$Listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
	$Listener.Start()
	$Port = $Listener.LocalEndpoint.Port
	$Listener.Stop()

	$Preferences = @{
		"marionette.port"                               = $Port
		"browser.shell.checkDefaultBrowser"             = $false
		"app.update.enabled"                            = $false
		"datareporting.policy.dataSubmissionEnabled"    = $false
		"browser.aboutwelcome.enabled"                  = $false
		"browser.startup.homepage_override.mstone"      = "ignore"
		"intl.accept_languages"                         = "en-US"
	}
	$Preferences.GetEnumerator() | ForEach-Object -Process {"user_pref(`"$($_.Key)`", $(ConvertTo-Json -InputObject $_.Value));"} | Set-Content -Path "$($Browser.Profile)\user.js"

	Start-BrowserProcess -Path $Path -Arguments "--headless", "--marionette", "--remote-allow-system-access", "--no-remote", "--profile", $Browser.Profile

	$Client = $null
	$Deadline = (Get-Date).AddSeconds(60)
	while (-not $Client)
	{
		try
		{
			$Client = [Net.Sockets.TcpClient]::new("127.0.0.1", $Port)
		}
		catch
		{
			if ((Get-Date) -gt $Deadline)
			{
				throw "Firefox did not start"
			}
			Start-Sleep -Milliseconds 200
		}
	}
	$Client.ReceiveTimeout = 60000
	$Browser.Socket = $Client.GetStream()

	# Firefox speaks first
	Read-Firefox | Out-Null
	Invoke-Firefox -Command WebDriver:NewSession -Parameters @{capabilities = @{alwaysMatch = @{acceptInsecureCerts = $true}}} | Out-Null
	Invoke-Firefox -Command WebDriver:SetTimeouts -Parameters @{script = 50000} | Out-Null

	$ID = Invoke-Firefox -Command Addon:Install -Parameters @{path = $Package; temporary = $true}
	$HostName = Invoke-FirefoxScript -Code "return WebExtensionPolicy.getByID('$ID').mozExtensionHostname" -Context chrome

	# Firefox may replace its first tab while it starts
	$Deadline = (Get-Date).AddSeconds(10)
	while (-not $Browser.Page)
	{
		try
		{
			$Handle = @(Invoke-Firefox -Command WebDriver:GetWindowHandles)[0]
			Switch-FirefoxTab -Handle $Handle
			$Browser.Page = Invoke-Firefox -Command WebDriver:GetWindowHandle
		}
		catch
		{
			if ((Get-Date) -gt $Deadline)
			{
				throw
			}
			Start-Sleep -Milliseconds 100
		}
	}
	$Browser.Extension = (Invoke-Firefox -Command WebDriver:NewWindow -Parameters @{type = "tab"}).handle
	Switch-FirefoxTab -Handle $Browser.Extension
	Open-Page -Url "moz-extension://$HostName/options/options.html"
	Switch-FirefoxTab -Handle $Browser.Page
	Open-Page -Url $Url
}
#endregion Firefox

#region Both
function Start-Browser
{
	param
	(
		[string]$Kind,
		[string]$Path,
		[string]$Package,
		[string]$Url
	)

	$Browser.Kind = $Kind
	$Browser.Profile = [IO.Directory]::CreateTempSubdirectory("translator-$Kind-").FullName

	if ($Kind -eq "chrome")
	{
		Start-Chrome -Path $Path -Package $Package -Url $Url
	}
	else
	{
		Start-Firefox -Path $Path -Package $Package -Url $Url
	}
}

function Open-Page
{
	param ([string]$Url)

	if ($Browser.Kind -eq "chrome")
	{
		Invoke-Chrome -Method Page.navigate -Parameters @{url = $Url} -Session $Browser.Page | Out-Null
		Wait-ChromePage -Session $Browser.Page -Url $Url
	}
	else
	{
		Invoke-Firefox -Command WebDriver:Navigate -Parameters @{url = $Url} | Out-Null
	}
}

# Run the body of an async function in the tab under test. W is the window as the page sees it
function Invoke-Page
{
	param ([string]$Code)

	if ($Browser.Kind -eq "chrome")
	{
		Invoke-ChromeScript -Session $Browser.Page -Code "(async () => { const W = window; $Code })()"
	}
	else
	{
		Invoke-FirefoxScript -Code "const W = window.wrappedJSObject || window; $Code"
	}
}

# Run the body of an async function in the page of the extension. api is the extension API
function Invoke-Extension
{
	param ([string]$Code)

	if ($Browser.Kind -eq "chrome")
	{
		return Invoke-ChromeScript -Session $Browser.Extension -Code "(async () => { const api = chrome; $Code })()"
	}

	# The test sandbox does not see the extension API, so it is taken from the page itself
	Switch-FirefoxTab -Handle $Browser.Extension
	try
	{
		Invoke-FirefoxScript -Code (@'
const page = window.wrappedJSObject || window, api = page.browser;
const real = (value) => page.JSON.parse(JSON.stringify(value));
const wrap = (target) => new Proxy(target, { get: (t, name) => typeof t[name] === 'function'
  ? (...a) => t[name](...a.map(real)) : wrap(t[name]) });
return (async (api) => {
'@ + $Code + "})(wrap(api))")
	}
	finally
	{
		Switch-FirefoxTab -Handle $Browser.Page
	}
}

function Stop-Browser
{
	try
	{
		if ($Browser.Kind -eq "chrome")
		{
			Invoke-Chrome -Method Browser.close | Out-Null
		}
		else
		{
			Invoke-Firefox -Command Marionette:Quit -Parameters @{flags = @("eForceQuit")} | Out-Null
		}
	}
	catch
	{
		# The browser may close before it answers
		Write-Debug -Message "$_"
	}

	if ($Browser.Process -and -not $Browser.Process.WaitForExit(10000))
	{
		$Browser.Process.Kill($true)
	}

	# Child processes let go of the profile
	Start-Sleep -Seconds 1
	Remove-Item -Path $Browser.Profile -Recurse -Force -ErrorAction Ignore
}
#endregion Both
