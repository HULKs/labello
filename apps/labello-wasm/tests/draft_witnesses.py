"""Opt-in Chromium witnesses for the package 02 local draft lifecycle."""

import argparse
import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path

from playwright.async_api import async_playwright
from stylus_input import Scenario, application, require, until


# Resolve only after the transaction commits, including reads used for assertions.
TRANSACT = """async ([operation, key, value]) => {
    const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('labello-workspace-v2', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('drafts');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction('drafts', operation === 'get' ? 'readonly' : 'readwrite');
            const store = tx.objectStore('drafts');
            const request = operation === 'get' ? store.get(key) : store.put(value, key);
            tx.oncomplete = () => resolve(request.result ?? null);
            tx.onabort = () => reject(tx.error);
        });
    } finally { db.close(); }
}"""


async def d11(context, scenario):
    writer = await context.new_page()
    # A document at the application origin without another running cleanup.
    await writer.route("**/witness-tab", lambda route: route.fulfill(body="draft fixture"))
    await writer.goto(scenario.origin + "/witness-tab")
    config = await scenario.request("GET", "/datasets/stylus/admin")
    expired = "2000-01-01T00:00:00Z"
    def record(key, timestamp):
        return json.dumps({"recordType": "admin", "record": {
            "version": 2, "key": key, "server": scenario.api, "userId": "admin",
            "datasetId": "stylus", "kind": "admin_config", "updatedAt": timestamp,
            "baseline": config, "config": config,
        }})

    # getAll is key-ordered. The trailing expired key proves the sweep finished.
    key, sentinel = "fixture-a", "fixture-z"
    for candidate in (key, sentinel):
        await writer.evaluate(TRANSACT, ["put", candidate, record(candidate, expired)])
    replacement = record(key, datetime.now(timezone.utc).isoformat())
    replacement_committed = False

    async def replace():
        nonlocal replacement_committed
        await writer.evaluate(TRANSACT, ["put", key, replacement])
        replacement_committed = True

    reader = await context.new_page()
    await reader.expose_binding("replaceAfterScan", lambda _: replace())
    await reader.add_init_script("""(() => {
        const scans = new WeakSet();
        const scan = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function(...args) {
            if (this.name === 'drafts') scans.add(this.transaction);
            return scan.apply(this, args);
        };
        const proto = IDBTransaction.prototype;
        const complete = Object.getOwnPropertyDescriptor(proto, 'oncomplete');
        Object.defineProperty(proto, 'oncomplete', {...complete, set(callback) {
            complete.set.call(this, callback && (async event => {
                if (scans.has(this)) await window.replaceAfterScan();
                callback.call(this, event);
            }));
        }});
    })()""")
    await reader.goto(scenario.origin + "/?api=" + scenario.api + "/&dataset=stylus")
    async def swept():
        return await writer.evaluate(TRANSACT, ["get", sentinel, None]) is None
    await until(swept, "expired-control-was-not-collected")
    require(replacement_committed, "replacement transaction did not commit")
    require(await writer.evaluate(TRANSACT, ["get", key, None]) == replacement,
            "D11: replacement committed after the scan must survive cleanup")


async def d12(context, scenario, fail):
    await context.add_init_script("""
        (() => {
            const get = IDBObjectStore.prototype.get;
            const put = IDBObjectStore.prototype.put;
            window.draftProbe = {reads: 0, committedIds: []};
            IDBObjectStore.prototype.get = function(key) {
                if (this.name === 'drafts' && String(key).includes(':draft:')) {
                    window.draftProbe.reads++;
                    if (FAIL && window.draftProbe.reads === 1)
                        throw new DOMException('fixture read failure', 'UnknownError');
                }
                return get.call(this, key);
            };
            IDBObjectStore.prototype.put = function(value, key) {
                if (this.name === 'drafts' && String(key).includes(':draft:'))
                    this.transaction.addEventListener('complete', () => {
                        const payload = JSON.parse(value).record.payload;
                        if (payload.payloadType === 'annotation') {
                            window.draftProbe.committedIds.push(
                                ...payload.payload.annotations.map(annotation => annotation.annotationId));
                        }
                    });
                return put.call(this, value, key);
            };
        })()
    """.replace("FAIL", str(fail).lower()))
    recovered = False

    async def recover_if_needed(page):
        nonlocal recovered
        if recovered or not await page.evaluate("window.draftProbe.reads"):
            return
        failure = page.get_by_text("Cannot protect this draft", exact=False)
        await until(failure.is_visible, "D12: local draft protection failure is not visible")
        await page.get_by_role("button", name="Retry", exact=True).click()

        async def retried():
            return await page.evaluate("window.draftProbe.reads >= 2")
        await until(retried, "Retry did not repeat the draft read")
        recovered = True

    # A recovery dialog may cover the image until the user chooses Retry.
    await scenario.open(1440, 1000, False, "cdp", "chromium",
                        before_image=recover_if_needed if fail else None)
    page = scenario.page

    async def read_started():
        return await page.evaluate("window.draftProbe.reads > 0")

    await until(read_started, "initial assignment draft read missing")
    if fail:
        await recover_if_needed(page)
    await scenario.gesture((0.2, 0.2), (0.5, 0.5), pointer="mouse")
    await scenario.saved_addition()
    annotation_id = scenario.last_draft["edits"]["changes"][0]["annotation_id"]

    async def committed():
        return await page.evaluate("id => window.draftProbe.committedIds.includes(id)", annotation_id)
    await until(committed, "D12: drawn annotation has no committed browser draft")


async def main(args):
    with application(dist=args.dist, server_binary=args.server_binary) as (origin, api, _):
        async with async_playwright() as driver:
            browser = await driver.chromium.launch(args=["--enable-unsafe-swiftshader",
                "--use-gl=angle", "--use-angle=swiftshader"])
            context = await browser.new_context(viewport={"width": 1440, "height": 1000})
            scenario = Scenario(context, origin, api)
            async def ready():
                try:
                    return (await context.request.get(api + "/health")).ok
                except Exception:
                    return False
            await until(ready, "server-startup")
            await scenario.seed("bounding_box")
            if args.case == "d11":
                await d11(context, scenario)
            else:
                await d12(context, scenario, args.case == "d12")
            await browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=["d11", "d12", "d12-control"])
    parser.add_argument("--dist", type=Path)
    parser.add_argument("--server-binary", type=Path)
    asyncio.run(main(parser.parse_args()))
