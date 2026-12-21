"""Local web timing only. Run via pnpm exec tsx scripts/pa-a07.ts."""
import math
import os
import time
import uuid
from playwright.sync_api import sync_playwright, expect

groups = 'http://127.0.0.1:8102/v1/groups'
web = 'http://127.0.0.1:5173'
joins, points = [], []


def call(method, url, body=None, user=1, token='', expected=200):
    headers = {'Authorization': f'Bearer local-{user}',
               'Idempotency-Key': str(uuid.uuid4()), 'Invite-Token': token}
    response = api.fetch(url, method=method, headers=headers, data=body, timeout=6000)
    if response.status != expected:
        raise RuntimeError(f'{method} expected {expected}, received {response.status}')
    if expected in (200, 201):
        return response.json()


def invite(group):
    return call('POST', group + '/invites', {'channel': 'link'}, expected=201)['link']


def timing(values):
    if values:
        print('n', len(values), 'ms', values, 'max', max(values),
              'p95', sorted(values)[math.ceil(.95 * len(values)) - 1], flush=True)


def open_groups(page):
    # Authentication is a UI fixture; timing still uses the real local Groups/Location services.
    def identity(route):
        if route.request.url.endswith('/otp/request'):
            route.fulfill(status=202, json={'accepted': True})
        elif route.request.url.endswith('/otp/verify'):
            route.fulfill(json={'accessToken': 'pa07-ui-fixture', 'tokenType': 'Bearer', 'expiresIn': 900})
        else:
            route.abort()

    page.route(web + '/v1/auth/**', identity)
    page.goto(web)
    page.get_by_label('Email', exact=True).fill('timing@example.test')
    page.get_by_role('button', name='Request email code', exact=True).click()
    page.get_by_label('Email code').fill('012345')
    page.get_by_role('button', name='Verify', exact=True).click()
    page.get_by_role('button', name='Groups', exact=True).click()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('PA07_CHROMIUM'))
    api = p.request.new_context()
    try:
        viewer = browser.new_page()
        viewer.set_default_timeout(8000)
        open_groups(viewer)
        viewer.get_by_text('Switch to user 2').click()
        viewer.get_by_text('My groups', exact=True).wait_for()
        # Start timing just before clicking Accept. Finish on the joining client's visible group.
        for i in range(20):
            name = f'Timing {i:02}'
            gid = call('POST', groups, {'name': name}, expected=201)['id']
            group = groups + '/' + gid
            viewer.get_by_label('Invitation link or token').fill(invite(group))
            start = time.perf_counter()
            viewer.get_by_text('Accept', exact=True).click()
            viewer.get_by_text(name + ' · 2 · forming', exact=True).wait_for()
            joins.append(round((time.perf_counter() - start) * 1000, 2))
        call('POST', groups + '/invites/response', {'decision': 'accept'},
             3, invite(group).split('#')[1], 204)
        viewer.get_by_text('Refresh', exact=True).click()
        sender = browser.new_page()
        open_groups(sender)
        for page in (viewer, sender):
            page.get_by_text(name + ' · 3 · active', exact=True).click()
            page.get_by_text('Share demo point', exact=True).wait_for()
        url = f'http://127.0.0.1:8105/v1/groups/{gid}/location'
        marker = viewer.locator('span[title="User 1"]')
        # Check a newer sequence survives a late point and a conflicting replay.
        share = call('POST', url + '/shares', {'durationSeconds': 900}, expected=201)
        path = url + '/shares/' + share['id']
        for seq, lon in [(2, .005), (1, .008), (2, .008)]:
            call('PUT', path + '/point', {'latitude': .0042, 'longitude': lon,
                 'sequence': seq, 'capturedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}, expected=204)
        latest = call('GET', url, user=2)['shares'][0]['latestPoint']
        assert latest['sequence'] == 2 and latest['longitude'] == .005
        expect(marker).to_have_css('visibility', 'visible')
        print('Point ordering passed', flush=True)
        # Simulate a disconnected viewer while the sender revokes sharing.
        viewer.context.set_offline(True)
        try:
            expect(marker).to_have_count(0, timeout=10000)
            call('DELETE', path, expected=204)
        finally:
            viewer.context.set_offline(False)
        viewer.get_by_text('No visible points or pins').wait_for()
        expect(marker).to_have_count(0)
        print('Offline clear and reconnect after stop passed', flush=True)
        # Alternate places so a previously rendered point cannot satisfy the next sample.
        sender.get_by_text('Share demo point', exact=True).click()
        sender.get_by_text('Confirm sharing', exact=True).click()
        marker.wait_for()
        for i in range(20):
            place, left = ('Garden', '50%') if i % 2 == 0 else ('East bridge', '80%')
            sender.get_by_role('button', name=place, exact=True).click()
            start = time.perf_counter()
            sender.get_by_text('Send selected point', exact=True).click()
            viewer.wait_for_function("""left => document.querySelector('span[title="User 1"]')?.style.left === left""",
                                     arg=left, timeout=8000)
            points.append(round((time.perf_counter() - start) * 1000, 2))
        sender.get_by_text('Stop sharing', exact=True).click()
        expect(marker).to_have_count(0, timeout=8000)
        print('Stop cleared the viewer', flush=True)
        assert max(joins) < 2000 and sorted(points)[18] < 3000
    finally:
        print('Join visibility')
        timing(joins)
        print('Browser point visibility')
        timing(points)
        api.dispose()
        browser.close()
