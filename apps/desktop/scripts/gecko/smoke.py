"""Exercise Svelte chrome in real Gecko, using only loopback pages and a temp profile."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
import tempfile
from threading import Thread
import time

from marionette_driver.marionette import Marionette
from marionette_driver.by import By
from marionette_driver.keys import Keys
from release import REVISION, WORK


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        title = {'/one': 'First fixture', '/two': 'Second fixture', '/three': 'Third fixture'}.get(self.path)
        if not title:
            self.send_error(404); return
        body = f'<!doctype html><title>{title}</title><h1>{title}</h1>'.encode()
        self.send_response(200); self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

    def log_message(self, *args):
        pass


def exercise(client, base):
    def js(code, *args):
        return client.execute_script(code, script_args=list(args))

    def wait(code, *args):
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if js(code, *args):
                return
            time.sleep(.15)
        with client.using_context('chrome'):
            state = js('''const b = window.gBrowser.selectedBrowser, s = b.browsingContext.sessionHistory;
              return {url:b.currentURI.spec, back:b.canGoBack, forward:b.canGoForward, count:s?.count, index:s?.index,
                nativeBack:document.getElementById('Browser:Back')?.getAttribute('disabled'),
                buttons:[...document.querySelectorAll('#zenith-shell button')].map(t=>[t.textContent,t.disabled]),
                selected:window.gBrowser.selectedTab.label, visible:window.gBrowser.visibleTabs.map(t=>t.label),
                address:document.querySelector('#zenith-shell [data-address]')?.value};''')
        raise AssertionError(f'Timed out waiting for {code} {args}; {state}')

    def click(action):
        selector = f'#zenith-shell [data-action="{action}"]'
        wait('return !document.querySelector(arguments[0]).disabled', selector)
        client.find_element(By.CSS_SELECTOR, selector).click()

    def loaded(path):
        url = base + path
        wait('return window.gBrowser.selectedBrowser.currentURI.spec === arguments[0]', url)
        # A committed URI alone does not imply a finished document/history entry.
        # Clicking native chrome can select a tab without changing WebDriver's target.
        handle = js('return ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs")'
                    '.NavigableManager.getIdForBrowser(window.gBrowser.selectedBrowser)')
        with client.using_context('content'):
            client.switch_to_window(handle, focus=False)
            wait('return document.URL === arguments[0] && document.readyState === "complete"', url)
        wait('return document.querySelector("#zenith-shell [data-address]").value === arguments[0]', url)

    def navigate(path):
        field = client.find_element(By.CSS_SELECTOR, '#zenith-shell [data-address]')
        field.click(); field.clear(); field.send_keys(base + path, Keys.ENTER)
        loaded(path)

    client.start_session(); client.set_context('chrome')
    wait('return !!document.querySelector("#zenith-shell [data-address]")')
    assert js('return Services.appinfo.platformVersion') == '161.0'
    navigate('/one'); navigate('/two')
    click('back'); loaded('/one')
    click('forward'); loaded('/two')
    click('new-tab'); wait('return window.gBrowser.selectedBrowser.currentURI.spec !== arguments[0]', base + '/two')
    navigate('/three')
    wait('return [...document.querySelectorAll("#zenith-shell [data-tab]")].some(t=>t.textContent.includes("Second fixture"))')
    next(t for t in client.find_elements(By.CSS_SELECTOR, '#zenith-shell [data-tab]') if 'Second fixture' in t.text).click()
    loaded('/two')
    with client.using_context('content'):
        wait('return document.title === "Second fixture"')
        assert js('return typeof window.gBrowser === "undefined" && !document.getElementById("zenith-shell")')
    count = js('return window.gBrowser.tabs.length')
    click('new-tab'); wait('return window.gBrowser.tabs.length === arguments[0] + 1', count)
    click('close-tab'); wait('return window.gBrowser.tabs.length === arguments[0]', count)
    print('PASS: address, Back/Forward, tab create/switch/close and content isolation', flush=True)
    before = client.process_id
    client.restart(in_app=True)
    assert client.process_id != before, 'Expected a different browser process'
    wait('return !!document.querySelector("#zenith-shell [data-address]")')
    wait('return arguments[0].every(u => [...window.gBrowser.tabs].some(t=>t.linkedBrowser.currentURI.spec===u))',
         [base + '/two', base + '/three'])
    for path, title in [('/two', 'Second fixture'), ('/three', 'Third fixture')]:
        wait('return [...document.querySelectorAll("#zenith-shell [data-tab]")].some(t=>t.textContent===arguments[0])', title)
        next(t for t in client.find_elements(By.CSS_SELECTOR, '#zenith-shell [data-tab]') if t.text == title).click()
        loaded(path)
    print(f'PASS: both restored tabs switched and fully loaded after restart ({before} -> {client.process_id})', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-build', action='store_true', help='Require the locally compiled Zenith binary; never fall back to Zen.')
    args = parser.parse_args()
    if args.source_build:
        from overlay import source_binary
        binary = source_binary()
    else:
        binary = WORK / 'shell-runtime/zen.exe'
        if (binary.parent / '.zenith-release').read_text().strip() != REVISION:
            raise ValueError('Expected the pinned, overlaid development runtime')
    print(f'Testing {binary}', flush=True)
    with ThreadingHTTPServer(('127.0.0.1', 0), Pages) as server, tempfile.TemporaryDirectory(dir=WORK) as tmp:
        Thread(target=server.serve_forever, daemon=True).start()
        # Test-only environment, never set by gecko:dev or the source build.
        os.environ.update(MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1', MOZ_DISABLE_NONLOCAL_CONNECTIONS='1')
        client = Marionette(app='fxdesktop', bin=str(binary), port=0, workspace=tmp,
                            gecko_log=str(WORK / 'shell-smoke.log'), headless=True,
                            app_args=['-no-remote', '-remote-allow-system-access', '-purgecaches'],
                            prefs={'zen.welcome-screen.seen': True, 'browser.startup.page': 3,
                                   'zen.workspaces.continue-where-left-off': True, 'browser.sessionstore.interval': 1000})
        try:
            exercise(client, f'http://127.0.0.1:{server.server_port}')
        finally:
            client.cleanup(); server.shutdown()


if __name__ == '__main__':
    main()
