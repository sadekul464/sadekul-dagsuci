#!/usr/bin/env python3
"""লেন্স সাইটে বসানো, Google Cloud Shell থেকে (https://shell.cloud.google.com)।

লাইভ সাইটের হুবহু একটি কপি বানায়, কপিতে শুধু লেন্সের ফাইলগুলো বদলায়, মিলিয়ে দেখে, তারপর সেটিকে লাইভ করে।
মাঝপথে কিছু না মিললে থেমে যায়, লাইভ সাইট আগের মতোই থাকে। লগইনের চাবি (token) এই Shell-এর বাইরে কোথাও যায় না,
শুধু Firebase-এ। আগের অবস্থায় ফেরা: python3 lens-install.py rollback
"""
import gzip, hashlib, json, os, pathlib, re, subprocess, sys, time, urllib.error, urllib.parse, urllib.request

PROJECT = SITE = 'dag-suchi'
LIVE = os.environ.get('LENS_LIVE', f'https://{SITE}.web.app')
API = os.environ.get('LENS_API', 'https://firebasehosting.googleapis.com') + '/v1beta1/'
SOURCE = os.environ.get('LENS_SOURCE', 'https://raw.githubusercontent.com/sadekul464/sadekul-dagsuci/claude/exciting-newton-jsyzrb')
BEFORE = pathlib.Path.home() / '.dag-suchi-before-lens'
AI = 'https://generativelanguage.googleapis.com'
token = ''


def stop(message):
    sys.exit(f'\n❌ {message}\nলাইভ সাইটে কিছু বদলায়নি।')


def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'Cache-Control': 'no-cache', 'User-Agent': 'lens-install'}), timeout=60) as r:
        return r.read()


def call(method, path, body=None, raw=None, **query):
    url = path if path.startswith('http') else API + path
    if query:
        url += '?' + urllib.parse.urlencode(query)
    headers = {'Authorization': 'Bearer ' + token, 'X-Goog-User-Project': PROJECT,
               'Content-Type': 'application/octet-stream' if raw is not None else 'application/json'}
    data = raw if raw is not None else json.dumps(body).encode() if body is not None else None
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data, headers, method=method), timeout=120) as r:
            text = r.read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f'Firebase {e.code}: {e.read().decode(errors="replace")[:600]}') from None
    return json.loads(text) if text.strip().startswith(b'{') else {}


def login():
    global token
    print('১. Google লগইন দেখা হচ্ছে (Authorize চাইলে চাপুন)…')
    try:
        token = os.environ.get('LENS_TOKEN') or subprocess.run(['gcloud', 'auth', 'print-access-token'], check=True, capture_output=True, text=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError) as e:
        stop('Google লগইন পাওয়া গেল না। এটি https://shell.cloud.google.com থেকে চালান। ' + (getattr(e, 'stderr', '') or str(e))[:400])


def live_version():
    found = call('GET', f'sites/{SITE}/releases', pageSize=1).get('releases') or [{}]
    return found[0].get('version', {}).get('name') or stop('লাইভ সাইটের এখনকার সংস্করণ পাওয়া গেল না।')


def files_of(version):
    found, page = {}, ''
    while True:
        got = call('GET', version + '/files', pageSize=1000, **({'pageToken': page} if page else {}))
        found.update({f['path']: f['hash'] for f in got.get('files', [])})
        page = got.get('nextPageToken')
        if not page:
            return found


def release(version, **body):
    call('POST', f'sites/{SITE}/releases', body, versionName=version)


def swap(name, text, old, new):
    if text.count(old) != 1:
        stop(f'{name}-এ “{old[:50]}” {text.count(old)} বার আছে, একবার থাকার কথা। সাইটের ফাইল হয়তো বদলেছে।')
    return text.replace(old, new)


def changed_files():
    """পথ -> নতুন ফাইল। লাইভ ফাইলের উপরেই বদল বসে।"""
    out = {'/' + n: fetch(f'{SOURCE}/{n}') for n in ('lens.html', 'lens-ai.js', 'docscan.js')}
    guide = fetch(f'{SOURCE}/lens-setup.md').decode()
    edits = re.findall(r'খুঁজুন:\n```\n(.+?)\n```\nবদলে:\n```\n(.+?)\n```', guide)
    card = re.search(r'```html\n(.+?)\n```', guide)
    if len(edits) != 4 or not card:
        stop('lens-setup.md ঠিকমতো পড়া গেল না।')
    side, home = fetch(f'{LIVE}/side.js').decode(), fetch(f'{LIVE}/home.html').decode()
    if 'lens.html' not in side:
        for old, new in edits:
            side = swap('side.js', side, old, new)
        out['/side.js'] = side.encode()
    if 'href="lens.html"' not in home:
        mark = '<a href="onnanno.html"'
        out['/home.html'] = swap('home.html', home, mark, card[1] + '\n    ' + mark).encode()
    for name, change in json.loads(fetch(f'{SOURCE}/lens-changes.json')).items():
        now = fetch(f'{LIVE}/{name}')
        if hashlib.sha256(now).hexdigest() == change['after']:
            continue
        if hashlib.sha256(now).hexdigest() != change['before']:
            stop(f'{name} সাইটে এর মধ্যে বদলেছে, তাই পুরোনো বদল চাপানো হলো না। Claude-কে জানান।')
        lines = now.decode().splitlines(keepends=True)
        for start, end, new in reversed(change['edits']):
            lines[start:end] = new
        made = ''.join(lines).encode()
        if hashlib.sha256(made).hexdigest() != change['after']:
            stop(f'{name} ঠিকমতো তৈরি হলো না।')
        out['/' + name] = made
    return out


def with_ai(config):
    """নিরাপত্তা নিয়মে Gemini-র ঠিকানা যোগ।"""
    seen = 0
    for rule in config.get('headers', []):
        for key, value in rule.get('headers', {}).items():
            if key.lower() == 'content-security-policy' and "connect-src 'self'" in value:
                seen += 1
                if AI not in value:
                    rule['headers'][key] = value.replace("connect-src 'self'", "connect-src 'self' " + AI, 1)
    if not seen:
        stop('সাইটের নিরাপত্তা নিয়ম (Content-Security-Policy) খুঁজে পাওয়া গেল না।')
    return config


def install():
    login()
    old = live_version()
    print('২. লাইভ সাইটের উপর বদল তৈরি হচ্ছে…')
    new = changed_files()
    packed = {path: gzip.compress(data, 9, mtime=0) for path, data in new.items()}
    hashes = {path: hashlib.sha256(data).hexdigest() for path, data in packed.items()}
    before = files_of(old)
    for path in ('/side.js', '/home.html', '/pdfsplit-lens.js', '/share.js'):
        if path not in before:
            stop(f'সাইটে {path} ফাইলটি পাওয়া গেল না।')
    if all(before.get(p) == h for p, h in hashes.items()):
        return print(f'\n✅ আগে থেকেই বসানো আছে: {LIVE}/lens.html')
    print('৩. সাইটের কপি বানানো হচ্ছে…')
    job = call('POST', f'sites/{SITE}/versions:clone', {'sourceVersion': old, 'finalize': False, 'exclude': {'regexes': ['^' + re.escape(p) + '$' for p in new]}})
    for _ in range(150):
        if job.get('done'):
            break
        time.sleep(2)
        job = call('GET', job['name'])
    copy = job.get('response', {}).get('name') or stop('সাইটের কপি বানানো গেল না: ' + json.dumps(job)[:400])
    print(f'৪. {len(new)}টি ফাইল কপিতে বসানো হচ্ছে: ' + ', '.join(p[1:] for p in new))
    need = call('POST', copy + ':populateFiles', {'files': hashes})
    by_hash = {h: packed[p] for p, h in hashes.items()}
    for h in need.get('uploadRequiredHashes', []):
        call('POST', f"{need['uploadUrl']}/{h}", raw=by_hash[h])
    config = with_ai(call('GET', old).get('config', {}))
    call('PATCH', copy, {'config': config, 'status': 'FINALIZED'}, updateMask='config,status')
    print('৫. কপিটা মিলিয়ে দেখা হচ্ছে…')
    if files_of(copy) != {**before, **hashes}:
        stop('কপির ফাইল মূল সাইটের সাথে মেলেনি, তাই লাইভ করা হলো না।')
    made = call('GET', copy)
    if made.get('status') != 'FINALIZED' or made.get('config') != config:
        stop('কপির নিয়মগুলো মূল সাইটের সাথে মেলেনি, তাই লাইভ করা হলো না।')
    if live_version() != old:
        stop('এর মধ্যে অন্য কেউ সাইট আপলোড করেছে। আবার চালান।')
    if '/side.js' in new or not BEFORE.exists():  # দ্বিতীয়বার চালালে লেন্স বসানোর আগের সংস্করণটিই থাকে
        BEFORE.write_text(old)
    release(copy, message='লেন্স যোগ')
    print('৬. লাইভ হয়েছে। সাইট খুলে দেখা হচ্ছে…')
    for _ in range(20):
        try:
            if all(fetch(f'{LIVE}{p}?{time.time()}') == data for p, data in new.items()):
                return print(f'\n✅ হয়ে গেছে। {LIVE}/lens.html খুলে দেখুন (একবার Ctrl + Shift + R চাপুন)।\nসমস্যা হলে আগের অবস্থায় ফেরা: python3 lens-install.py rollback')
        except urllib.error.URLError:
            pass
        time.sleep(3)
    print('\n⚠ লাইভ করা হয়েছে, কিন্তু সব ফাইল এখনো নতুন দেখাচ্ছে না। কয়েক মিনিট পরে সাইট দেখুন। ঠিক না হলে: python3 lens-install.py rollback')


def rollback():
    if not BEFORE.exists():
        stop('আগের সংস্করণের হিসাব এখানে নেই। Firebase Console > Hosting থেকে Rollback করুন।')
    login()
    release(BEFORE.read_text().strip(), type='ROLLBACK')
    BEFORE.unlink()
    print('✅ সাইট আগের অবস্থায় ফিরেছে।')


if __name__ == '__main__':
    try:
        rollback() if sys.argv[1:] == ['rollback'] else install()
    except (RuntimeError, urllib.error.URLError, TimeoutError) as e:
        sys.exit(f'\n❌ কাজটি শেষ হলো না: {e}\nএই লেখাটা Claude-কে দিন।')
