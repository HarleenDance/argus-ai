"""Exercise the bundled UI and real save API against verify.py's disposable profile."""

import json
import os
from pathlib import Path


def verify_workspace(base, access, token):
    from playwright.sync_api import expect, sync_playwright

    with sync_playwright() as pw:
        chrome = Path(os.environ.get("CHROME_PATH", r"C:\Program Files\Google\Chrome\Application\chrome.exe"))
        browser = pw.chromium.launch(executable_path=str(chrome) if chrome.is_file() else None)
        try:
            page = browser.new_page(viewport={"width": 1380, "height": 850},
                                    extra_http_headers={"X-Argus-Desktop": access})
            page.set_default_timeout(10000)
            errors, pending = [], []
            page.on("pageerror", lambda error: errors.append((str(error), error.stack)))

            def intercept(route):
                req = route.request
                if not req.url.startswith(base + "/"):
                    route.abort()
                elif req.method == "PUT" and "/api/workspace/files/" in req.url and not pending:
                    pending.append(route)
                else:
                    route.continue_()

            page.route("**/*", intercept)
            page.add_init_script("localStorage.setItem('argus_token'," + json.dumps(token) + ")")
            page.goto(base + "/workspace")
            by_id = page.get_by_test_id
            editor = page.locator(".monaco-editor .view-lines").first
            save = by_id("workspace-save-btn")
            chat = by_id("chat-mode-input")
            expect(editor).to_contain_text("return 1", timeout=15000)

            def reachable(locator):
                expect(locator).to_be_in_viewport(ratio=0.98)
                assert locator.evaluate("""el => {
                  const r = el.getBoundingClientRect()
                  return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
                }"""), "Control covered by another panel"

            for width, height in [(1380, 850), (1060, 720), (820, 640)]:
                page.set_viewport_size({"width": width, "height": height})
                page.wait_for_function("""() => {
                    const el = document.querySelector('.monaco-editor')
                    return el && el.offsetWidth >= 400 && el.getBoundingClientRect().right <= innerWidth
                }""")
                if width < 1380:
                    expect(chat).to_be_hidden()
                reachable(save)
                reachable(by_id("workspace-review-btn"))
                if not chat.is_visible():
                    by_id("workspace-toggle-chat").click()
                reachable(chat)
                if width == 1380:
                    chat.fill("Keep this draft")
                expect(chat).to_have_value("Keep this draft")
                reachable(by_id("chat-mode-send-btn"))
                if width < 1380:
                    page.keyboard.press("Escape")
                    expect(chat).to_be_hidden()
                if width == 820:
                    by_id("ide-activity-explorer").click()
                    expect(by_id("workspace-files")).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(by_id("workspace-files")).to_be_hidden()
                print("Viewport", width, height, "editor", page.locator(".monaco-editor").first.bounding_box()["width"])

            def replace(number):
                editor.click(position={"x": 8, "y": 8})
                page.keyboard.press("Control+a")
                page.keyboard.insert_text("def check(): return " + number)
                expect(editor).to_contain_text("return " + number)

            def saved(response):
                return "/api/workspace/files/" in response.url and response.request.method == "PUT"

            replace("111")
            with page.expect_request(lambda req: req.method == "PUT" and "/api/workspace/files/" in req.url):
                save.click()
            expect(save).to_be_disabled()
            replace("222")
            with page.expect_response(saved) as first:
                pending[0].continue_()
            assert first.value.ok
            expect(save).to_be_enabled()
            expect(editor).to_contain_text("return 222")
            with page.expect_response(saved) as second:
                save.click()
            assert second.value.ok
            page.reload()
            expect(editor).to_contain_text("return 222")
            expect(save).to_be_disabled()
            # Browser-private test directories exercise real FileSystemHandles without
            # opening a native dialog or granting access to any files on the host.
            page.set_viewport_size({"width": 1380, "height": 850})
            page.evaluate("""async () => {
              const root = await navigator.storage.getDirectory()
              const dirs = []
              for (const name of ['one', 'two']) {
                const parent = await root.getDirectoryHandle(name, { create: true })
                const dir = await parent.getDirectoryHandle('demo', { create: true })
                dirs.push(dir)
                for (const file of ['local.py', '.env']) {
                  const handle = await dir.getFileHandle(file, { create: true })
                  const stream = await handle.createWritable()
                  await stream.write('def check(): return ' + (name === 'one' ? '333' : '444'))
                  await stream.close()
                }
              }
              const picks = [dirs[0], dirs[1], dirs[0]]
              window.showDirectoryPicker = async () => picks.shift()
              window.readDemo = async i => (await (await dirs[i].getFileHandle('local.py')).getFile()).text()
            }""")
            choose = by_id("workspace-open-local-btn")
            local = by_id("workspace-file-local.py")
            choose.click()
            local.click()
            expect(editor).to_contain_text("return 333")
            expect(by_id("workspace-file-.env")).to_have_count(0)
            replace("555")
            choose.click()
            expect(editor).to_have_count(0)
            local.click()
            expect(editor).to_contain_text("return 444")
            choose.click()
            expect(editor).to_contain_text("return 555")
            expect(save).to_be_enabled()
            save.click()
            expect(save).to_be_disabled()
            page.wait_for_function("async () => (await window.readDemo(0)).includes('555')")
            assert "444" in page.evaluate("window.readDemo(1)")
            by_id("workspace-exit-local-btn").click()
            expect(editor).to_contain_text("return 222")
            page.wait_for_load_state("networkidle")
            page.close()
            assert not errors, errors
            print("Workspace controls, draft, in-flight edits, reload and same-name folders passed.")
        finally:
            browser.close()
