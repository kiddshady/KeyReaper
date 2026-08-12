#!/usr/bin/env python3
"""Ridiculous RAR Cracker - Python worker process"""
import sys, json, subprocess, time, string, itertools, os, re, tempfile

UNRAR = r"C:\Program Files\WinRAR\UnRAR.exe"

# Hashcat engine (GPU). Device 3 = AMD iGPU: the RTX 3060 is blocked by a
# toolchain mismatch (driver ptxas 8.5 vs hashcat PTX 9.2) until the driver
# is updated. Change HASHCAT_DEVICE to '1' once the NVIDIA driver is current.
HASHCAT = r"C:\tools\hashcat712\hashcat-7.1.2\hashcat.exe"
RAR2JOHN = r"C:\tools\john\john-1.9.0-jumbo-1-win64\run\rar2john.exe"
HASHCAT_DEVICE = '1'

CHARSETS = {
    'lower': string.ascii_lowercase,
    'upper': string.ascii_uppercase,
    'digits': string.digits,
    'symbols': '!@#$%^&*()_+-=[]{}|;:,.<>?/~`',
}

MUTATION_NAMES = ['capitalize', 'upper', 'years', 'numbers', 'leet', 'symbols']
YEARS = list(range(1980, 2030))
NUMBERS = list(range(0, 10000))
SYMBOL_SUFFIXES = ['!', '@', '#', '$', '%', '*', '123', '1234', '12345', '!@#']

CHECKPOINT_INTERVAL = 200
REPORT_INTERVAL = 25


def test_password(rar_path, password):
    """Test a single password against the RAR file using UnRAR.exe.
    The password goes via stdin (-p with no value triggers UnRAR's
    interactive prompt, which reads from stdin) so it never appears in
    the command line (visible in process lists) and special characters
    (&, |, ", spaces...) can't break the invocation."""
    try:
        result = subprocess.run(
            [UNRAR, 't', '-p', '-y', '-inul', rar_path],
            input=password + '\n',
            capture_output=True, text=True, timeout=60
        )
        return result.returncode == 0
    except subprocess.TimeoutExpired:
        return False
    except Exception:
        return False


def extract_rar_hash(rar_path):
    """Extract the RAR hash with rar2john. Returns the $rar5$/$RAR3$ part."""
    try:
        result = subprocess.run([RAR2JOHN, rar_path], capture_output=True, text=True, timeout=30)
        out = result.stdout.strip()
        if not out:
            return None
        idx = out.find(':$')
        if idx == -1:
            return None
        return out[idx + 1:]
    except Exception:
        return None


def hashcat_mode_for(hash_str):
    """Map a rar2john hash to the hashcat 7.x mode number."""
    if hash_str.startswith('$rar5$'):
        return 13000
    if hash_str.startswith('$RAR3$*0*'):
        return 23700
    if hash_str.startswith('$RAR3$*1*'):
        return 23800
    return None


def parse_hashcat_speed(text):
    """Parse 'Speed.#03........: 9310 H/s' into a number."""
    m = re.search(r'Speed\.#\d+[^:]*:\s+([\d.]+)\s+([kMG]?H/s)', text)
    if not m:
        return 0
    val = float(m.group(1))
    unit = m.group(2)
    mult = {'H/s': 1, 'kH/s': 1e3, 'MH/s': 1e6, 'GH/s': 1e9}
    return round(val * mult.get(unit, 1), 1)


def run_hashcat(hash_str, hc_mode, wl_path, outfile, worker_id, send_fn):
    """Run hashcat against a wordlist chunk. Returns (password|None, status)."""
    session_name = f'kr_worker_{worker_id}_{os.getpid()}'
    cmd = [HASHCAT, '-m', str(hc_mode), '-a', '0', '-d', HASHCAT_DEVICE,
           '--potfile-disable', '--outfile-format=2', '--outfile', outfile,
           '--status', '--status-timer=2', '--session', session_name,
           hash_str, wl_path]
    hc_dir = os.path.dirname(HASHCAT)
    # Stale outfile from a previous run would be read as a false positive
    try:
        if os.path.exists(outfile):
            os.remove(outfile)
    except Exception:
        pass
    for attempt in range(2):
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=hc_dir)
        except Exception as e:
            return None, f'failed to start: {e}'
        out_lines = []
        status = 'running'
        for line in proc.stdout:
            line = line.strip()
            out_lines.append(line)
            if 'Status' in line and 'Cracked' in line:
                status = 'cracked'
            elif 'Status' in line and 'Exhausted' in line:
                status = 'exhausted'
            m = re.search(r'Progress\.+:\s+(\d+)/(\d+)', line)
            if m:
                send_fn({'progress': True, 'tried': int(m.group(1)), 'current': hash_str[:14], 'speed': 0, 'elapsed': 0, 'workerId': worker_id})
            m2 = re.search(r'Speed\.#\d+[^:]*:\s+([\d.]+)\s+([kMG]?H/s)', line)
            if m2:
                val = float(m2.group(1))
                unit = m2.group(2)
                mult = {'H/s': 1, 'kH/s': 1e3, 'MH/s': 1e6, 'GH/s': 1e9}
                send_fn({'progress': True, 'tried': 0, 'current': hash_str[:14], 'speed': round(val * mult.get(unit, 1), 1), 'elapsed': 0, 'workerId': worker_id})
        proc.wait()
        # Outfile is the ground truth: if it has content, the password was found.
        # outfile-format=2 (plain) writes ONLY the password, no 'hash:' prefix.
        try:
            with open(outfile, 'r', encoding='utf-8', errors='ignore') as f:
                first = f.readline().strip()
            if first:
                if ':' in first:
                    return first.split(':', 1)[1], 'cracked'
                return first, 'cracked'
        except Exception:
            pass
        if status == 'exhausted':
            return None, 'exhausted'
        if proc.returncode == 0:
            return None, status
        # Non-zero exit: retry once (hashcat 7.x intermittently dies on AMD ADL warnings)
        if attempt == 0:
            continue
        tail = '\n'.join(out_lines[-8:])
        return None, f'exit {proc.returncode}: {tail}'
    return None, 'running'


def send(obj):
    """Send JSON line to stdout for main process"""
    sys.stdout.write(json.dumps(obj) + '\n')
    sys.stdout.flush()


def normalize_mutations(mutations):
    if mutations is True:
        return set(MUTATION_NAMES)
    if isinstance(mutations, list):
        return set(mutations)
    return set()


def variants_per_word(muts):
    """How many variants each word produces under the given mutation set."""
    n = 1  # the original word
    if 'capitalize' in muts: n += 1
    if 'upper' in muts: n += 1
    if 'years' in muts: n += len(YEARS)
    if 'numbers' in muts: n += len(NUMBERS)
    if 'leet' in muts: n += 1
    if 'symbols' in muts: n += len(SYMBOL_SUFFIXES)
    return n


def generate_dictionary(wordlist_path, worker_id, num_workers, mutations, skip=0):
    """Generate passwords from a wordlist, optionally with mutations.
    mutations: False = plain words only; True = all mutations (legacy);
    or a list of names: capitalize, upper, years, numbers, leet, symbols.
    skip: number of this worker's items to discard (resume support)."""
    with open(wordlist_path, 'r', encoding='utf-8', errors='ignore') as f:
        words = [line.strip() for line in f if line.strip()]

    total = len(words)
    chunk = total // num_workers if num_workers > 0 else total
    start = worker_id * chunk
    end = (worker_id + 1) * chunk if worker_id < num_workers - 1 else total
    muts = normalize_mutations(mutations)

    skipped = 0
    for i in range(start, end):
        word = words[i]
        variants = [word]
        if 'capitalize' in muts:
            variants.append(word.capitalize())
        if 'upper' in muts:
            variants.append(word.upper())
        if 'years' in muts:
            for year in YEARS:
                variants.append(f"{word}{year}")
        if 'numbers' in muts:
            for n in NUMBERS:
                variants.append(f"{word}{n}")
        if 'leet' in muts:
            variants.append(word.replace('a', '@').replace('e', '3').replace('i', '1').replace('o', '0').replace('s', '$'))
        if 'symbols' in muts:
            for sym in SYMBOL_SUFFIXES:
                variants.append(f"{word}{sym}")
        for v in variants:
            if skipped < skip:
                skipped += 1
                continue
            yield v


def generate_bruteforce(charset, min_len, max_len, worker_id, num_workers, skip=0):
    """Generate all combinations of charset from min_len to max_len"""
    total = 0
    skipped = 0
    for length in range(min_len, max_len + 1):
        for combo in itertools.product(charset, repeat=length):
            if total % num_workers == worker_id:
                if skipped < skip:
                    skipped += 1
                else:
                    yield ''.join(combo)
            total += 1


def generate_mask(mask, worker_id, num_workers, skip=0):
    """Generate passwords from a mask pattern
    ?l = lowercase, ?u = uppercase, ?d = digit, ?s = symbol, ?a = all, literal chars otherwise"""
    positions = []
    i = 0
    while i < len(mask):
        if mask[i] == '?' and i + 1 < len(mask):
            t = mask[i + 1]
            if t == 'l':
                positions.append(string.ascii_lowercase)
            elif t == 'u':
                positions.append(string.ascii_uppercase)
            elif t == 'd':
                positions.append(string.digits)
            elif t == 's':
                positions.append(CHARSETS['symbols'])
            elif t == 'a':
                positions.append(string.ascii_lowercase + string.ascii_uppercase + string.digits + CHARSETS['symbols'])
            else:
                positions.append(t)
            i += 2
        else:
            positions.append(mask[i])
            i += 1

    total = 0
    skipped = 0
    for combo in itertools.product(*positions):
        if total % num_workers == worker_id:
            if skipped < skip:
                skipped += 1
            else:
                yield ''.join(combo)
        total += 1


def generate_passwordlist(passwords, worker_id, num_workers, skip=0):
    """Generate passwords straight from a pasted list (one per line)."""
    total = 0
    skipped = 0
    for pw in passwords:
        if total % num_workers == worker_id:
            if skipped < skip:
                skipped += 1
            else:
                yield pw
        total += 1


def estimate_total(config):
    """Total attempts across ALL workers, for ETA purposes."""
    mode = config['mode']
    if mode == 'dictionary':
        try:
            with open(config['wordlistPath'], 'r', encoding='utf-8', errors='ignore') as f:
                words = [line.strip() for line in f if line.strip()]
        except Exception:
            return 0
        muts = normalize_mutations(config.get('mutations', False))
        return len(words) * variants_per_word(muts)
    if mode == 'bruteforce':
        charset_str = ''
        for cs in config.get('charsets', ['lower']):
            charset_str += CHARSETS.get(cs, cs)
        if config.get('customCharset'):
            charset_str = config['customCharset']
        min_len = config.get('minLength', 1)
        max_len = config.get('maxLength', 4)
        return sum(len(charset_str) ** l for l in range(min_len, max_len + 1))
    if mode == 'mask':
        mask = config['mask']
        positions = []
        i = 0
        while i < len(mask):
            if mask[i] == '?' and i + 1 < len(mask):
                t = mask[i + 1]
                if t == 'l':
                    positions.append(len(string.ascii_lowercase))
                elif t == 'u':
                    positions.append(len(string.ascii_uppercase))
                elif t == 'd':
                    positions.append(len(string.digits))
                elif t == 's':
                    positions.append(len(CHARSETS['symbols']))
                elif t == 'a':
                    positions.append(len(string.ascii_lowercase + string.ascii_uppercase + string.digits + CHARSETS['symbols']))
                else:
                    positions.append(1)
                i += 2
            else:
                positions.append(1)
                i += 1
        total = 1
        for p in positions:
            total *= p
        return total
    if mode == 'passwordlist':
        return len(config.get('passwords', []))
    return 0


def checkpoint_path(checkpoint_dir, worker_id):
    return os.path.join(checkpoint_dir, f'worker-{worker_id}.json')


def read_checkpoint(checkpoint_dir, worker_id):
    if not checkpoint_dir:
        return 0
    try:
        with open(checkpoint_path(checkpoint_dir, worker_id)) as f:
            return json.load(f).get('index', 0)
    except Exception:
        return 0


def save_checkpoint(checkpoint_dir, worker_id, index):
    if not checkpoint_dir:
        return
    try:
        os.makedirs(checkpoint_dir, exist_ok=True)
        with open(checkpoint_path(checkpoint_dir, worker_id), 'w') as f:
            json.dump({'index': index}, f)
    except Exception:
        pass


def clear_checkpoint(checkpoint_dir, worker_id):
    if not checkpoint_dir:
        return
    try:
        p = checkpoint_path(checkpoint_dir, worker_id)
        if os.path.exists(p):
            os.remove(p)
    except Exception:
        pass


def main():
    config = json.loads(sys.stdin.readline())

    rar_path = config['rarPath']
    mode = config['mode']
    worker_id = config.get('workerId', 0)
    num_workers = config.get('numWorkers', 1)
    checkpoint_dir = config.get('checkpointDir')
    engine = config.get('engine', 'unrar')

    # ===== Hashcat engine (GPU) =====
    if engine == 'hashcat':
        if not os.path.exists(HASHCAT):
            send({'error': f'hashcat not found at {HASHCAT}. Install it or switch to the UnRAR engine.'})
            return
        if not os.path.exists(RAR2JOHN):
            send({'error': f'rar2john not found at {RAR2JOHN}. Install John the Ripper or switch to the UnRAR engine.'})
            return
        if not os.path.exists(rar_path):
            send({'error': f'RAR file not found: {rar_path}'})
            return

        hash_str = extract_rar_hash(rar_path)
        if not hash_str:
            send({'error': 'Failed to extract the RAR hash with rar2john. Corrupt or unsupported archive?'})
            return
        hc_mode = hashcat_mode_for(hash_str)
        if not hc_mode:
            send({'error': f'Unsupported RAR hash format: {hash_str[:24]}...'})
            return

        if mode == 'benchmark':
            t0 = time.time()
            speed = 0
            hc_dir = os.path.dirname(HASHCAT)
            for attempt in range(2):
                try:
                    result = subprocess.run(
                        [HASHCAT, '-m', str(hc_mode), '-b', '-d', HASHCAT_DEVICE,
                         '--session', f'kr_bench_{os.getpid()}'],
                        capture_output=True, text=True, timeout=120, cwd=hc_dir
                    )
                except Exception as e:
                    send({'error': f'hashcat benchmark failed: {e}'})
                    return
                speed = parse_hashcat_speed(result.stdout + result.stderr)
                if speed > 0 or result.returncode == 0:
                    break
            elapsed = time.time() - t0
            send({'benchmark': True, 'speed': speed, 'tried': 0, 'elapsed': round(elapsed, 2), 'engine': 'hashcat'})
            return

        # Cracking: write this worker's chunk to a temp wordlist, let hashcat test it
        skip = read_checkpoint(checkpoint_dir, worker_id) if checkpoint_dir else 0
        if mode == 'dictionary':
            gen = generate_dictionary(config['wordlistPath'], worker_id, num_workers, config.get('mutations', False), skip)
        elif mode == 'bruteforce':
            charset_str = ''
            for cs in config.get('charsets', ['lower']):
                charset_str += CHARSETS.get(cs, cs)
            if config.get('customCharset'):
                charset_str = config['customCharset']
            gen = generate_bruteforce(charset_str, config.get('minLength', 1), config.get('maxLength', 4), worker_id, num_workers, skip)
        elif mode == 'mask':
            gen = generate_mask(config['mask'], worker_id, num_workers, skip)
        elif mode == 'passwordlist':
            gen = generate_passwordlist(config.get('passwords', []), worker_id, num_workers, skip)
        else:
            send({'error': f'Unknown mode: {mode}'})
            return

        if worker_id == 0:
            send({'info': True, 'total': estimate_total(config)})

        wl_dir = checkpoint_dir or tempfile.gettempdir()
        os.makedirs(wl_dir, exist_ok=True)
        wl_path = os.path.join(wl_dir, f'wordlist-{worker_id}.txt')
        written = 0
        with open(wl_path, 'w', encoding='utf-8', errors='ignore') as f:
            for p in gen:
                f.write(p + '\n')
                written += 1

        if written == 0:
            clear_checkpoint(checkpoint_dir, worker_id)
            send({'exhausted': True, 'tried': skip, 'elapsed': 0, 'workerId': worker_id})
            return

        outfile = wl_path + '.cracked'
        start_time = time.time()
        found_pw, status = run_hashcat(hash_str, hc_mode, wl_path, outfile, worker_id, send)
        elapsed = round(time.time() - start_time, 2)

        if found_pw:
            clear_checkpoint(checkpoint_dir, worker_id)
            send({'found': True, 'password': found_pw, 'tried': skip + written, 'elapsed': elapsed, 'workerId': worker_id})
        elif status == 'exhausted':
            clear_checkpoint(checkpoint_dir, worker_id)
            send({'exhausted': True, 'tried': skip + written, 'elapsed': elapsed, 'workerId': worker_id})
        else:
            clear_checkpoint(checkpoint_dir, worker_id)
            send({'error': f'hashcat exited abnormally (status: {status})', 'workerId': worker_id})
        return

    # Benchmark mode: measure UnRAR attempts per second against this RAR
    if mode == 'benchmark':
        if not os.path.exists(rar_path):
            send({'error': f'RAR file not found: {rar_path}'})
            return
        if not os.path.exists(UNRAR):
            send({'error': f'UnRAR.exe not found at {UNRAR}. Install WinRAR or fix the path.'})
            return
        t0 = time.time()
        n = 0
        for i in range(10):
            test_password(rar_path, f'benchmark-fake-{i}')
            n += 1
        elapsed = time.time() - t0
        speed = n / elapsed if elapsed > 0 else 0
        send({'benchmark': True, 'speed': round(speed, 1), 'tried': n, 'elapsed': round(elapsed, 2)})
        return

    # Validate target and tooling before cracking
    if not os.path.exists(rar_path):
        send({'error': f'RAR file not found: {rar_path}'})
        return
    if not os.path.exists(UNRAR):
        send({'error': f'UnRAR.exe not found at {UNRAR}. Install WinRAR or fix the path.'})
        return

    # Resume support: skip attempts already tried (from checkpoint)
    skip = read_checkpoint(checkpoint_dir, worker_id) if checkpoint_dir else 0

    # Build password generator based on mode
    if mode == 'dictionary':
        gen = generate_dictionary(config['wordlistPath'], worker_id, num_workers, config.get('mutations', False), skip)
    elif mode == 'bruteforce':
        charset_str = ''
        for cs in config.get('charsets', ['lower']):
            charset_str += CHARSETS.get(cs, cs)
        if config.get('customCharset'):
            charset_str = config['customCharset']
        min_len = config.get('minLength', 1)
        max_len = config.get('maxLength', 4)
        gen = generate_bruteforce(charset_str, min_len, max_len, worker_id, num_workers, skip)
    elif mode == 'mask':
        gen = generate_mask(config['mask'], worker_id, num_workers, skip)
    elif mode == 'passwordlist':
        gen = generate_passwordlist(config.get('passwords', []), worker_id, num_workers, skip)
    else:
        send({'error': f'Unknown mode: {mode}'})
        return

    # Report the total attempt count for ETA (worker 0 only)
    if worker_id == 0:
        send({'info': True, 'total': estimate_total(config)})

    count = 0
    start_time = time.time()

    # Test passwords
    for password in gen:
        if test_password(rar_path, password):
            elapsed = time.time() - start_time
            clear_checkpoint(checkpoint_dir, worker_id)
            send({
                'found': True,
                'password': password,
                'tried': skip + count + 1,
                'elapsed': round(elapsed, 2),
                'workerId': worker_id
            })
            return

        count += 1
        if count % CHECKPOINT_INTERVAL == 0:
            save_checkpoint(checkpoint_dir, worker_id, count)
        if count % REPORT_INTERVAL == 0:
            elapsed = time.time() - start_time
            speed = count / elapsed if elapsed > 0 else 0
            send({
                'progress': True,
                'tried': skip + count,
                'current': password,
                'speed': round(speed, 1),
                'elapsed': round(elapsed, 2),
                'workerId': worker_id
            })

    # Exhausted
    elapsed = time.time() - start_time
    clear_checkpoint(checkpoint_dir, worker_id)
    send({
        'exhausted': True,
        'tried': skip + count,
        'elapsed': round(elapsed, 2),
        'workerId': worker_id
    })


if __name__ == '__main__':
    main()
