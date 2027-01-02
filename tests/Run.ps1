<#
	.SYNOPSIS
	Test the built extension in a real browser

	.DESCRIPTION
	The copy under test talks to the stand-in translators of Server.ps1 and has access to the local site,
	because activeTab needs a click on the toolbar button.

	Text is compared with Test-Same and Contains: the comparison operators of PowerShell ignore invisible characters.

	.EXAMPLE
	.\tests\Run.ps1 -Kind firefox -Path "C:\Program Files\Mozilla Firefox\firefox.exe"
#>
#Requires -Version 7.4
param
(
	[Parameter(Mandatory = $true)]
	[ValidateSet("chrome", "firefox")]
	[string]
	$Kind,

	[Parameter(Mandatory = $true)]
	[string]
	$Path
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Root = Split-Path -Path $PSScriptRoot

. "$PSScriptRoot\Browsers.ps1"

#region Helpers
function Start-Site
{
	# Take a free port
	$Listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
	$Listener.Start()
	$Port = $Listener.LocalEndpoint.Port
	$Listener.Stop()

	$Site = [hashtable]::Synchronized(@{
		Url      = "http://127.0.0.1:$Port"
		# The same pages as another site
		Other    = "http://localhost:$Port"
		# The same pages as a site on the internet: a prefix with an IP address takes requests for any name
		Public   = "http://$($PublicName):$Port"
		Folder   = $PSScriptRoot
		Listener = [Net.HttpListener]::new()
		Requests = [Collections.Concurrent.ConcurrentQueue[object]]::new()
		Errors   = [Collections.Concurrent.ConcurrentQueue[string]]::new()
		# How many requests to refuse with 429
		Limited  = 0
		# Names of programs that Google without a key does not answer any more, separated by spaces
		Refused  = ""
	})
	$Site.Listener.Prefixes.Add("$($Site.Url)/")
	$Site.Listener.Prefixes.Add("$($Site.Other)/")
	# Firefox goes to the public name over IPv6
	$Site.Listener.Prefixes.Add("http://[::1]:$Port/")
	$Site.Listener.Start()
	Start-ThreadJob -FilePath "$PSScriptRoot\Server.ps1" -ArgumentList $Site | Out-Null

	$Site
}

# Copy the built extension and turn it to the stand-ins
function New-Package
{
	$Folder = [IO.Directory]::CreateTempSubdirectory("translator-ext-").FullName
	Copy-Item -Path "$Root\dist\$Kind\*" -Destination $Folder -Recurse

	$Services = [IO.File]::ReadAllText("$Folder\background\services.js")
	$Addresses = [ordered]@{
		"https://translate.googleapis.com"   = $Site.Url
		"https://translation.googleapis.com" = $Site.Url
		"https://api-free.deepl.com"         = $Site.Url
		"https://api.deepl.com"              = "$($Site.Url)/pro"
	}
	foreach ($Address in $Addresses.Keys)
	{
		if (-not $Services.Contains($Address))
		{
			throw "$Address is not in services.js"
		}
		$Services = $Services.Replace($Address, $Addresses[$Address])
	}
	[IO.File]::WriteAllText("$Folder\background\services.js", $Services)

	$Main = [IO.File]::ReadAllText("$Folder\background\main.js")
	[IO.File]::WriteAllText("$Folder\background\main.js", $Main.Replace('"translate.googleapis.com"', '"127.0.0.1"'))

	$Manifest = Get-Content -Path "$Folder\manifest.json" -Raw | ConvertFrom-Json -AsHashtable
	$Manifest["host_permissions"] = @("*://*/*")
	$Manifest | ConvertTo-Json -Depth 20 | Set-Content -Path "$Folder\manifest.json"

	$Folder
}

# Pack the copy under test as the given version
function New-Archive
{
	param ([string]$Version)

	$Manifest = Get-Content -Path "$Package\manifest.json" -Raw | ConvertFrom-Json -AsHashtable
	$Manifest["version"] = $Version
	$Manifest | ConvertTo-Json -Depth 20 | Set-Content -Path "$Package\manifest.json"

	$Archive = Join-Path -Path ([IO.Path]::GetTempPath()) -ChildPath "translator-$PID-$Version.xpi"
	Remove-Item -Path $Archive -Force -ErrorAction Ignore
	[IO.Compression.ZipFile]::CreateFromDirectory($Package, $Archive)

	$Archive
}

function Wait-Until
{
	param
	(
		[scriptblock]$Check,
		[double]$Timeout
	)

	$Deadline = (Get-Date).AddSeconds($Timeout)
	while ($true)
	{
		$Value = & $Check
		if ($Value -isnot [bool])
		{
			throw "The check must return true or false"
		}
		if ($Value -or (Get-Date) -gt $Deadline)
		{
			return $Value
		}
		Start-Sleep -Milliseconds 100
	}
}

$Results = [Collections.Generic.List[bool]]::new()

function Test-Case
{
	param
	(
		[string]$Name,
		[scriptblock]$Check,
		[double]$Timeout = 10
	)

	$Passed = $false
	$Detail = ""
	try
	{
		$Passed = Wait-Until -Check $Check -Timeout $Timeout
		if (-not $Passed)
		{
			$Detail = "never became true"
		}
	}
	catch
	{
		$Detail = "$_"
	}

	$Results.Add($Passed)
	Write-Output -InputObject "$($Passed ? "ok  " : "FAIL") $Name $Detail".TrimEnd()
}

function Test-Same
{
	param
	(
		[object]$Value,
		[string]$Expected
	)

	$Value -is [string] -and [string]::Equals($Value, $Expected, [StringComparison]::Ordinal)
}

function Get-Text
{
	param ([string]$ID)

	Invoke-Page -Code "return document.getElementById('$ID').textContent"
}

function Test-Text
{
	param
	(
		[string]$ID,
		[string]$Expected
	)

	Test-Same -Value (Get-Text -ID $ID) -Expected $Expected
}

# Everything that was sent for translation
function Get-Sent
{
	@($Site.Requests | ForEach-Object -Process {$_.Texts}) -join "`n"
}

function Get-Request
{
	param ([int]$Index)

	$Requests = $Site.Requests.ToArray()
	if (-not $Requests)
	{
		throw "Nothing was sent"
	}
	$Requests[$Index]
}

function Invoke-Tab
{
	param ([string]$Code)

	Invoke-Extension -Code "const tab = (await api.tabs.query({})).find((t) => (t.url || '').startsWith('$($Site.Url)')); $Code"
}

function Start-Translation
{
	param
	(
		[string]$Source = "auto",
		[string]$Target = "ru"
	)

	Invoke-Tab -Code "return JSON.stringify(await api.runtime.sendMessage({ type: 'start', tab: { id: tab.id, url: tab.url }, choice: { source: '$Source', target: '$Target' } }))"
}

function Stop-Translation
{
	Invoke-Tab -Code "return JSON.stringify(await api.runtime.sendMessage({ type: 'stop', tab: { id: tab.id, url: tab.url } }))"
}

# Translate a page with the user's key
function Start-Service
{
	param
	(
		[string]$Provider,
		[string]$Key,
		[string]$Target = "ru",
		[string]$Page = "page"
	)

	Invoke-Extension -Code "await api.storage.session.clear(); await api.storage.local.set({ $($Provider)Key: '$Key' });
		await api.storage.sync.set({ provider: '$Provider', alwaysSites: [], neverSites: [], neverLanguages: [] })"
	Open-Page -Url "$($Site.Url)/$Page.html"
	$Site.Requests.Clear()
	Start-Translation -Target $Target | Out-Null
}

function Get-Problem
{
	Invoke-Tab -Code "return (await api.tabs.sendMessage(tab.id, { type: 'state' }, JSON.parse('{`"frameId`":0}'))).error"
}

function Get-Spacing
{
	param
	(
		[object[]]$Parts,
		[string]$Html
	)

	Invoke-Extension -Code "await import('/content/segments.js'); const s = globalThis.translatorSegments;
		const { infos, pieces } = s.buildPieces($(ConvertTo-Json -InputObject $Parts -Compress)); s.fill(pieces[0], $(ConvertTo-Json -InputObject $Html), 'ru');
		return infos.map(s.render).join('|')"
}
#endregion Helpers

$Site = Start-Site
$Package = New-Package

try
{
	Start-Browser -Kind $Kind -Path $Path -Package $Package -Url "$($Site.Url)/empty.html"

	Invoke-Extension -Code "await api.storage.local.set({ consent: true }); await api.storage.sync.set({ target: 'ru' });"
	Open-Page -Url "$($Site.Url)/page.html"
	$Before = Invoke-Page -Code "return document.body.innerHTML"
	Test-Case "nothing is sent before the user asks" {$Site.Requests.Count -eq 0}
	Write-Output -InputObject "     start: $(Start-Translation)"

	#region Page
	Test-Case "heading, despite notranslate on <body>" {Test-Text heading "WELCOME TO THE TEST"}
	Test-Case "paragraph with inline tags" {Test-Text inline "THE QUICK BROWN FOX JUMPS OVER THE DOG."}
	Test-Case "inline tags go to Google as one sentence" {(Get-Sent).Contains("<a i=0>The</a> <a i=1>quick brown</a>")}
	Test-Case "text nodes are kept" {Invoke-Page "return W.inlineNodes.every((n) => n.parentNode?.id === 'inline')"}
	Test-Case "code stays, text around it changes" {Test-Text code "RUN npm install TO START."}
	Test-Case "pre, translate=no and editors are untouched" {
		(Test-Text pre 'const pre = "do not touch";') -and (Test-Text no "Brand name stays") -and (Test-Text edit "My own draft") -and (Test-Text textbox "Another draft")
	}
	Test-Case "editors and code are never sent" {
		$Sent = Get-Sent
		-not ("draft", "npm", "do not touch", "typed by me", "Brand" | Where-Object -FilterScript {$Sent.Contains($_)})
	}
	Test-Case "a word split by tags is sent whole" {(Get-Sent).Contains("Once upon a time") -and (Test-Text word "ONCE UPON A TIME")}
	Test-Case "ruby is sent without readings" {(Get-Sent).Replace("</a><a i=1>", "").Contains("人間です")}
	Test-Case "ruby readings disappear" {-not (Get-Text ruby).Contains("・")}
	Test-Case "line breaks in pre-wrap survive" {Test-Text lines "FIRST LINE`nSECOND LINE`n`nTHIRD LINE"}
	Test-Case "text already in the target language stays" {Test-Text russian "Этот абзац уже по-русски."}
	Test-Case "lost markers: segments are translated one by one" {Test-Text lost "LOSTMARKERS ONE TWO THREE"}
	Test-Case "escaped markup stays text" {Test-Text escape "USE <SCRIPT> & FRIENDS NOW"}
	Test-Case "site addresses and file names stay" {Test-Text address "READ example.com/docs AND setup.exe FIRST"}
	Test-Case "an empty answer leaves the text" {(Get-Sent).Contains("Emptyanswer") -and (Test-Text blank "Emptyanswer stays here")}
	Test-Case "numbers are not sent alone" {-not (Get-Sent).Contains("12 345")}
	Test-Case "tab title" {Test-Same (Invoke-Page "return document.title") "TEST PAGE TITLE"}
	Test-Case "placeholder and unnamed button" {
		Test-Same (Invoke-Page "return document.getElementById('hint').placeholder + '|' + document.getElementById('unnamed').value") "SEARCH HERE|PRESS ME"
	}
	Test-Case "form data is not changed" {
		Test-Same (Invoke-Page "const f = new FormData(document.forms[0], document.getElementById('named')); return f.get('action') + '|' + f.get('s')") "Save changes|First choice"
	}
	Test-Case "options are translated" {Test-Same (Invoke-Page "return document.getElementById('select').options[0].text") "FIRST CHOICE"}
	Test-Case "open shadow root" {Test-Same (Invoke-Page "return W.document.getElementById('open').root_.textContent") "TEXT IN OPEN SHADOW"}
	Test-Case "closed shadow root" {Test-Same (Invoke-Page "return W.document.getElementById('closed').root_.textContent") "TEXT IN CLOSED SHADOW"}
	Test-Case "frame" {Test-Same (Invoke-Page "return document.getElementById('frame').contentDocument.getElementById('f').textContent") "TEXT IN A FRAME"}
	Test-Case "html lang follows the translation" {Test-Same (Invoke-Page "return document.documentElement.lang") "ru"}
	#endregion Page

	#region Lazy loading
	Start-Sleep -Milliseconds 500
	Test-Case "lazy: far text is not sent" {
		$Sent = Get-Sent
		-not ("Far away", "of block 0 ", "Bottom of scroller" | Where-Object -FilterScript {$Sent.Contains($_)})
	}
	Test-Case "lazy: hidden text is not sent" {-not (Get-Sent).Contains("Hidden menu")}
	Invoke-Page "document.getElementById('menu').setAttribute('style', 'display: block')"
	Test-Case "hidden menu is translated once shown" {Test-Text menu "HIDDEN MENU ITEM"}
	Invoke-Page "document.getElementById('scroller').scrollTop = 99999"
	Test-Case "nested scroller" {Test-Text inner "BOTTOM OF SCROLLER"}
	Invoke-Page "document.getElementById('far').scrollIntoView()"
	Test-Case "far text is translated after scrolling" {Test-Text far "FAR AWAY PARAGRAPH"}
	Invoke-Page "document.getElementById('tall').scrollIntoView()"
	Test-Case "long block: visible part" {(Get-Text tall).Contains("BLOCK 0 HERE")}
	Start-Sleep -Milliseconds 500
	Test-Case "long block: the rest waits" {(Get-Text tall).Contains("Sentence j of block 399 here")}
	Invoke-Page "document.getElementById('next').scrollIntoView()"
	Test-Case "long block: end after scrolling" {(Get-Text tall).Contains("BLOCK 399 HERE")}
	#endregion Lazy loading

	#region Changes on the page
	Invoke-Page "scrollTo(0, 0); W.reactiveNode.data = 'Counter text two'"
	Test-Case "page rewrites a text node" {Test-Text reactive "COUNTER TEXT TWO"}
	Invoke-Page "const s = document.createElement('span'); s.textContent = ' plus more'; document.getElementById('heading').append(s)"
	Test-Case "inline element is added" {Test-Text heading "WELCOME TO THE TEST PLUS MORE"}
	Invoke-Page "document.getElementById('spa').innerHTML = '<article><p>Loaded later</p></article>'"
	Test-Case "block is added" {Test-Text spa "LOADED LATER"}
	Invoke-Page "document.title = 'New title'"
	Test-Case "tab title changes" {Test-Same (Invoke-Page "return document.title") "NEW TITLE"}
	Invoke-Page "const f = document.createElement('iframe'); f.id = 'added'; f.src = '/fresh-plants.html'; document.getElementById('frame').after(f)"
	Test-Case "frame is added" {Test-Same (Invoke-Page "return document.getElementById('added').contentDocument.getElementById('heading')?.textContent ?? ''") "FRESH TEXT ABOUT PLANTS"}
	Invoke-Page "document.getElementById('added').remove()"

	$SentBefore = $Site.Requests.Count
	Invoke-Page "const n = document.getElementById('number').firstChild; let i = 0;
		const t = setInterval(() => { n.data = 'tick ' + 'abcdefghijklmnopqrstuvwxyz'[i % 26] + ' word'; if (++i > 60) clearInterval(t) }, 50);"
	Start-Sleep -Seconds 4
	Test-Case "a ticking text does not flood Google" {$Site.Requests.Count - $SentBefore -le 9}
	Invoke-Page "document.getElementById('number').textContent = '12 345'"
	#endregion Changes on the page

	#region Show original
	Invoke-Page "document.getElementById('heading').lastChild.remove(); document.getElementById('spa').innerHTML = '';
		document.getElementById('menu').removeAttribute('style'); document.getElementById('reactive').textContent = 'Counter text one'"
	Start-Sleep -Milliseconds 600
	Stop-Translation | Out-Null

	Test-Case "original is restored exactly" {Test-Same (Invoke-Page "return document.body.innerHTML") $Before}
	if (-not $Results[-1])
	{
		$After = Invoke-Page "return document.body.innerHTML"
		$At = 0
		while ($At -lt $Before.Length -and $At -lt $After.Length -and $Before[$At] -ceq $After[$At])
		{
			$At++
		}
		$From = [Math]::Max(0, $At - 60)
		Write-Output -InputObject "     before: $($Before.Substring($From, [Math]::Min(140, $Before.Length - $From)))"
		Write-Output -InputObject "     after:  $($After.Substring($From, [Math]::Min(140, $After.Length - $From)))"
	}
	Test-Case "lang and title are restored" {Test-Same (Invoke-Page "return document.documentElement.lang + document.title") "enNew title"}
	#endregion Show original

	#region Privacy
	Test-Case "no Origin header that identifies the browser" {-not ($Site.Requests | Where-Object -FilterScript {"$($_.Headers["origin"])".Contains("extension://")})}
	Test-Case "no cookies or referrer" {-not ($Site.Requests | Where-Object -FilterScript {$_.Headers.ContainsKey("cookie") -or $_.Headers.ContainsKey("referer")})}
	#endregion Privacy

	Invoke-Page "getSelection().selectAllChildren(document.getElementById('no'))"
	Invoke-Tab "await api.tabs.sendMessage(tab.id, { type: 'selection', target: 'ru' })"
	Test-Case "selection panel" {Invoke-Page "return !!document.querySelector('sophia-translation')"}
	Test-Case "only the selection is translated" {(Test-Text no "Brand name stays") -and (Test-Same ((Get-Request -1).Texts -join "`n") "Brand name stays")}

	# Pure text functions, the same file in both browsers
	if ($Kind -eq "chrome")
	{
		Test-Case "comma moves to the next segment" {
			$Parts = @{text = "from a "}, @{text = "web server"}, @{text = " and then"}
			Test-Same (Get-Spacing $Parts "<a i=0>с</a> <a i=1>веб-сервера</a><a i=2>, а затем</a>") "с |веб-сервера|, а затем"
		}
		Test-Case "space next to an invisible element" {
			$Parts = @{text = "As of 2026"}, @{edge = $true}, @{text = ", the most"}
			Test-Same (Get-Spacing $Parts "<a i=0>На 2026 г.</a> <a i=1>наиболее</a>") "На 2026 г.| наиболее"
		}
		Test-Case "spaces around code in Chinese" {
			$Parts = @{text = "运行"}, @{gap = $true}, @{text = "即可"}
			Test-Same (Get-Spacing $Parts "<a i=0>Запустите</a><x i=1></x><a i=2>и готово</a>") "Запустите | и готово"
		}
	}

	# Google limits requests, then lets us in again
	$Site.Limited = 2
	Open-Page -Url "$($Site.Url)/second.html"
	Start-Sleep -Milliseconds 500
	Test-Case "translation is off after 'show original'" {Test-Text second "Second page text"}
	Start-Translation | Out-Null
	Test-Case "recovers after 429" {Test-Text second "SECOND PAGE TEXT"} -Timeout 20

	#region Rules
	Open-Page -Url "$($Site.Url)/empty.html"
	Test-Case "keeps translating within the site" {(Invoke-Page "return document.body.textContent").Contains("NOTHING SPECIAL")}
	Stop-Translation | Out-Null
	Invoke-Extension "await api.storage.session.clear(); await api.storage.sync.set({ alwaysLanguages: ['en'] })"
	Open-Page -Url "$($Site.Public)/page.html"
	Test-Case "always translate a language" {Test-Text heading "WELCOME TO THE TEST"}
	Invoke-Extension "await api.storage.session.clear()"
	$Site.Requests.Clear()
	Open-Page -Url "$($Site.Url)/page.html"
	Start-Sleep -Seconds 1
	Test-Case "always translate a language: not a site on this computer or local network" {
		(Test-Text heading "Welcome to the test") -and $Site.Requests.Count -eq 0
	}
	Invoke-Extension "await api.storage.session.clear(); await api.storage.sync.set({ alwaysLanguages: [], alwaysSites: ['127.0.0.1'] })"
	Open-Page -Url "$($Site.Url)/second.html"
	Test-Case "always translate a site" {Test-Text second "SECOND PAGE TEXT"}
	Invoke-Extension "await api.storage.session.clear(); await api.storage.sync.set({ alwaysSites: ['127.0.0.1'], neverSites: ['127.0.0.1'], neverLanguages: ['en'] })"
	Open-Page -Url "$($Site.Url)/second.html"
	Start-Sleep -Seconds 1
	Test-Case "never translate a site" {Test-Text second "Second page text"}
	Start-Translation | Out-Null
	Start-Sleep -Seconds 1
	Test-Case "never translate a language" {Test-Text second "Second page text"}
	Start-Translation -Source en | Out-Null
	Test-Case "a language picked by hand wins" {Test-Text second "SECOND PAGE TEXT"}
	#endregion Rules

	# The browser takes 8 KB in one value of the synced storage: about 400 sites
	Test-Case "long lists of sites are saved in parts" {
		Invoke-Extension "const { loadSettings, saveSettings } = await import('/lib/settings.js');
			const sites = Array.from({ length: 3000 }, (_, i) => 'site-number-' + i + '.example.com');
			await saveSettings({ neverSites: sites });
			const back = (await loadSettings()).neverSites;
			await saveSettings({ neverSites: ['example.org'] });
			const keys = Object.keys(await api.storage.sync.get(null)).filter((key) => key.startsWith('neverSites'));
			const short = (await loadSettings()).neverSites;
			await saveSettings({ neverSites: [] });
			return back.length === 3000 && back[2999] === sites[2999] && keys.length === 1 && short.length === 1"
	}

	#region Services with the user's key
	Start-Service cloud good
	Test-Case "Cloud API: page" {Test-Text inline "THE QUICK BROWN FOX JUMPS OVER THE DOG."}
	Test-Case "Cloud API: request" {
		$Request = Get-Request 0
		$Request.Path -ceq "/language/translate/v2" -and $Request.Data["format"] -ceq "html" -and -not $Request.Data.ContainsKey("source")
	}
	Start-Service cloud bad -Page fresh-apples
	Test-Case "Cloud API: bad key" {Test-Same (Get-Problem) "key"}
	Start-Service deepl good:fx
	Test-Case "DeepL Free: page" {Test-Text inline "THE QUICK BROWN FOX JUMPS OVER THE DOG."}
	Test-Case "DeepL: code stays" {Test-Text code "RUN npm install TO START."}
	Test-Case "DeepL: text already in the target language stays" {Test-Text russian "Этот абзац уже по-русски."}
	Test-Case "DeepL: language codes" {
		$Request = Get-Request 0
		$Request.Data["target_lang"] -ceq "RU" -and -not $Request.Data.ContainsKey("source_lang")
	}
	Test-Case "DeepL: nothing goes to Google" {Test-Same (@($Site.Requests | ForEach-Object -Process {$_.Path} | Select-Object -Unique) -join " ") "/v2/translate"}
	Test-Case "DeepL: no Origin header" {-not ($Site.Requests | Where-Object -FilterScript {$_.Headers.ContainsKey("origin")})}
	Start-Service deepl good -Target zh-TW -Page fresh-pears
	Test-Case "DeepL Pro: own host, traditional Chinese" {
		(Test-Text heading "FRESH TEXT ABOUT PEARS") -and (Get-Request 0).Path -ceq "/pro/v2/translate" -and (Get-Request 0).Data["target_lang"] -ceq "ZH-HANT"
	}
	Start-Service deepl empty:fx -Page fresh-plums
	Test-Case "DeepL: quota is used up" {Test-Same (Get-Problem) "quota"}
	Start-Service deepl bad -Page fresh-grapes
	Test-Case "DeepL: bad key" {Test-Same (Get-Problem) "key"}
	Start-Service deepl good:fx -Target la -Page fresh-cherries
	Test-Case "DeepL: unsupported language" {Test-Same (Get-Problem) "language"}
	Test-Case "errors are not repeated" {$Site.Requests.Count -le 3}
	#endregion Services with the user's key

	#region After an error
	Start-Service deepl bad -Page fresh-figs
	Test-Case "after an error: the page waits" {Test-Same (Get-Problem) "key"}
	$Site.Requests.Clear()
	Invoke-Page "const f = document.createElement('iframe'); f.src = '/fresh-kiwis.html'; document.body.append(f)"
	Test-Case "after an error: a new frame is translated" {(Get-Sent).Contains("kiwis")}
	Start-Sleep -Milliseconds 500
	Test-Case "after an error: a new frame does not send the page again" {-not (Get-Sent).Contains("figs")}
	Invoke-Page "history.pushState(null, '', '/fresh-dates.html')"
	Test-Case "after an error: moving within the page tries again" {(Get-Sent).Contains("figs")}
	Test-Case "after an error: the page waits again" {Test-Same (Get-Problem) "key"}
	$Site.Requests.Clear()
	Open-Page -Url "$($Site.Url)/slow-melons.html"
	Test-Case "after an error: the next page is translated" {(Get-Sent).Contains("melons")}
	Start-Sleep -Milliseconds 500
	Test-Case "after an error: leaving does not send the page again" {-not (Get-Sent).Contains("figs")}
	#endregion After an error

	#region Leaving for another site
	Invoke-Extension "await api.storage.session.clear(); await api.storage.sync.set({ provider: 'free', alwaysSites: ['localhost'] })"
	Open-Page -Url "$($Site.Url)/fresh-limes.html"
	Start-Sleep -Milliseconds 500
	$Site.Requests.Clear()
	Open-Page -Url "$($Site.Other)/slow-peaches.html"
	Test-Case "another site: its page is translated" {Test-Text heading "FRESH TEXT ABOUT PEACHES"}
	Start-Sleep -Milliseconds 500
	Test-Case "another site: the page left behind is not sent" {-not (Get-Sent).Contains("limes")}
	#endregion Leaving for another site

	#region Google without a key stops answering
	$Site.Refused = "gtx"
	$Site.Requests.Clear()
	Open-Page -Url "$($Site.Url)/fresh-lychees.html"
	Start-Translation | Out-Null
	Test-Case "Google refuses the extension: the error says what to do" {Test-Same (Get-Problem) "unavailable"}
	Start-Sleep -Milliseconds 500
	Test-Case "Google refuses the extension: it does not ask again or under another name" {
		$Site.Requests.Count -le 3 -and -not ($Site.Requests | Where-Object -FilterScript {$_.Client -cne "gtx"})
	}
	$Site.Refused = ""
	Stop-Translation | Out-Null
	#endregion Google without a key stops answering

	#region Settings page
	$Manifest = Get-Content -Path "$Root\dist\$Kind\manifest.json" -Raw | ConvertFrom-Json
	Test-Case "settings: the version of the extension" {
		Test-Same (Invoke-Extension "return document.getElementById('version').textContent") $Manifest.version
	}
	Test-Case "settings: links to the project and its issues" {
		Test-Same (Invoke-Extension "return [...document.querySelectorAll('.links a[href^=`"https://github.com/`"]')].map((a) => a.href + ' ' + !!a.textContent).join('|')") "$($Manifest.homepage_url)/issues true|$($Manifest.homepage_url) true"
	}
	# Put the browser into the given language and describe its list: the codes above the line, then how many are below it.
	# The line is a row that cannot be chosen, on Android a group without a name, on macOS <hr>
	$Options = "const { LANGUAGES, addLanguages } = await import('/lib/languages.js'); const real = api.i18n.getUILanguage;
		api.i18n.getUILanguage = () => '{0}'; const select = document.createElement('select'); document.body.append(select); addLanguages(select); select.remove(); api.i18n.getUILanguage = real;
		const list = [...select.children]; const line = list.findIndex((item) => item.tagName !== 'OPTION' || item.disabled); const below = new Set(list.slice(line + 1).map((item) => item.value));
		return list.slice(0, line).map((item) => item.value).join(' ') + ' | ' + LANGUAGES.every((code) => below.has(code)) + ' ' + (list.length - line - 1 === LANGUAGES.length)"
	Test-Case "languages: English and the browser's own come first" {Test-Same (Invoke-Extension $Options.Replace("{0}", "ru-RU")) "en ru | true true"}
	Test-Case "languages: an English browser has one on top" {Test-Same (Invoke-Extension $Options.Replace("{0}", "en-US")) "en | true true"}
	Test-Case "settings: a language from the top is shown there" {
		Invoke-Extension "const select = document.getElementById('target'); const before = select.value; select.value = 'en'; const index = select.selectedIndex; select.value = before; const line = select.querySelector('.line, optgroup, hr'); return index === 0 && (line.tagName !== 'OPTION' || (/^─+$/.test(line.text) && line.disabled))"
	}
	#endregion Settings page

	#region Text page
	Invoke-Extension "setTimeout(() => location.assign('/text/text.html'), 0)" | Out-Null
	# The page is ready once it has named the service: the buttons work from then on
	Wait-Until -Timeout 30 -Check {
		try
		{
			[bool](Invoke-Extension "return location.pathname === '/text/text.html' && !!document.getElementById('service')?.textContent")
		}
		catch
		{
			# The page is being replaced
			$false
		}
	} | Out-Null
	$Site.Requests.Clear()
	Invoke-Extension "document.getElementById('input').value = Array.from({ length: 70 }, (_, i) => 'Line ' + i + ' ' + 'word '.repeat(100)).join('\n\n');
		document.getElementById('translate').click()"
	Test-Case "text page: all lines are translated in place" {
		Invoke-Extension "const lines = document.getElementById('output').value.split('\n'); return lines.length === 139 && lines[0].startsWith('LINE 0 WORD') && lines[1] === '' && lines[138].startsWith('LINE 69 WORD')"
	}
	Test-Case "text page: a long text goes in parts" {$Site.Requests.Count -ge 2 -and -not ($Site.Requests | Where-Object -FilterScript {($_.Texts -join "").Length -gt 20000})}
	#endregion Text page

	#region The extension is updated
	# Chrome leaves the old script in the page, Firefox removes it
	if ($Kind -eq "chrome")
	{
		Open-Page -Url "$($Site.Url)/page.html"
		Start-Translation | Out-Null
		Test-Case "update: the page is translated" {Test-Text heading "WELCOME TO THE TEST"}
		Restart-Extension
		Invoke-Page "document.getElementById('spa').innerHTML = '<p>Loaded later</p>'"
		Test-Case "update: the page does not freeze and gets the original back" {Test-Text heading "Welcome to the test"}
		Start-Translation | Out-Null
		Test-Case "update: the page is translated again" {(Test-Text heading "WELCOME TO THE TEST") -and (Test-Text spa "LOADED LATER")}
		Restart-Extension
		Test-Case "update: a page where nothing happens gets the original back too" {(Test-Text heading "Welcome to the test") -and (Test-Text spa "Loaded later")}
		Start-Translation | Out-Null
		Test-Case "update: the page is translated once more" {Test-Text heading "WELCOME TO THE TEST"}
		Stop-Translation | Out-Null
		Test-Case "update: the original comes back" {(Test-Text heading "Welcome to the test") -and (Test-Text spa "Loaded later")}
	}
	elseif (Test-FirefoxUnsigned)
	{
		# A real update of an installed extension. The old version is asked to make way, see onUpdateAvailable in main.js
		Invoke-Firefox -Command Addon:Uninstall -Parameters @{id = $Browser.Addon} | Out-Null
		$Archives = (New-Archive -Version 1.0.0), (New-Archive -Version 1.0.1)
		Install-FirefoxPackage -Archive $Archives[0]
		Invoke-Extension "await api.storage.session.clear(); await api.storage.local.set({ consent: true });
			await api.storage.sync.set({ target: 'ru', provider: 'free', alwaysSites: [], neverSites: [], neverLanguages: [] })"
		Open-Page -Url "$($Site.Url)/page.html"
		Start-Translation | Out-Null
		Test-Case "update: the page is translated" {Test-Text heading "WELCOME TO THE TEST"}
		$Site.Requests.Clear()
		Install-FirefoxPackage -Archive $Archives[1]
		Test-Case "update: the new version is at work" {Test-Same (Invoke-Extension "return api.runtime.getManifest().version") "1.0.1"}
		Test-Case "update: the new version translates the page again" {(Get-Sent).Contains("Welcome to the test") -and (Test-Text heading "WELCOME TO THE TEST")}
		Stop-Translation | Out-Null
		Test-Case "update: the original comes back" {Test-Text heading "Welcome to the test"}
	}
	#endregion The extension is updated

	#region Access taken away
	# Firefox lets the user take away access to the translation service, Chrome does not
	if ($Kind -eq "firefox")
	{
		Invoke-Extension "await api.permissions.remove({ origins: ['*://*/*'] })" | Out-Null
		$Site.Requests.Clear()
		Test-Case "without access: the error is shown" {
			Test-Same (Invoke-Extension "return (await api.runtime.sendMessage({ type: 'translate', items: ['Hello again'], source: 'en', target: 'es' })).error") "access"
		}
		Test-Case "without access: nothing is sent" {$Site.Requests.Count -eq 0}
	}
	#endregion Access taken away
}
catch
{
	Write-Output -InputObject "FAIL $_`n$($_.ScriptStackTrace)"
	$Results.Add($false)
}
finally
{
	Stop-Browser
	$Site.Listener.Stop()
	Remove-Item -Path $Package -Recurse -Force -ErrorAction Ignore
	Remove-Item -Path (Join-Path -Path ([IO.Path]::GetTempPath()) -ChildPath "translator-$PID-*.xpi") -Force -ErrorAction Ignore
}

# An error in the stand-ins must not go unnoticed
foreach ($Message in $Site.Errors)
{
	Write-Output -InputObject "FAIL the test site: $Message"
	$Results.Add($false)
}

$Passed = @($Results | Where-Object -FilterScript {$_}).Count
Write-Output -InputObject "$($Kind): $Passed of $($Results.Count) passed"
exit ($Passed -eq $Results.Count ? 0 : 1)
