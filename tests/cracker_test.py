#!/usr/bin/env python3
"""Unit tests for cracker.py pure functions."""
import sys
import os
import json
import tempfile
import shutil

# Add src to path so we can import cracker
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

import cracker

# ---- hashcat_mode_for ----

def test_hashcat_mode_rar5():
    assert cracker.hashcat_mode_for('$rar5$abc123') == 13000

def test_hashcat_mode_rar3_type0():
    assert cracker.hashcat_mode_for('$RAR3$*0*data') == 23700

def test_hashcat_mode_rar3_type1():
    assert cracker.hashcat_mode_for('$RAR3$*1*data') == 23800

def test_hashcat_mode_unknown():
    assert cracker.hashcat_mode_for('$bcrypt$xyz') is None

def test_hashcat_mode_empty():
    assert cracker.hashcat_mode_for('') is None

# ---- parse_hashcat_speed ----

def test_parse_speed_hps():
    assert cracker.parse_hashcat_speed('Speed.#1.........: 9310 H/s') == 9310.0

def test_parse_speed_khs():
    assert cracker.parse_hashcat_speed('Speed.#2.........: 12.5 kH/s') == 12500.0

def test_parse_speed_mhs():
    assert cracker.parse_hashcat_speed('Speed.#3.........: 3.2 MH/s') == 3200000.0

def test_parse_speed_ghs():
    assert cracker.parse_hashcat_speed('Speed.#1.........: 1.5 GH/s') == 1500000000.0

def test_parse_speed_no_match():
    assert cracker.parse_hashcat_speed('Status.........: Running') == 0

def test_parse_speed_empty():
    assert cracker.parse_hashcat_speed('') == 0

# ---- normalize_mutations ----

def test_normalize_mutations_true():
    result = cracker.normalize_mutations(True)
    assert result == set(cracker.MUTATION_NAMES)

def test_normalize_mutations_list():
    result = cracker.normalize_mutations(['capitalize', 'leet'])
    assert result == {'capitalize', 'leet'}

def test_normalize_mutations_false():
    assert cracker.normalize_mutations(False) == set()

def test_normalize_mutations_none():
    assert cracker.normalize_mutations(None) == set()

def test_normalize_mutations_empty_list():
    assert cracker.normalize_mutations([]) == set()

# ---- variants_per_word ----

def test_variants_no_mutations():
    assert cracker.variants_per_word(set()) == 1

def test_variants_capitalize():
    assert cracker.variants_per_word({'capitalize'}) == 2

def test_variants_capitalize_and_upper():
    assert cracker.variants_per_word({'capitalize', 'upper'}) == 3

def test_variants_years():
    muts = cracker.normalize_mutations(['years'])
    expected = 1 + len(cracker.YEARS)
    assert cracker.variants_per_word(muts) == expected

def test_variants_all():
    muts = cracker.normalize_mutations(True)
    expected = 1  # original
    expected += 1  # capitalize
    expected += 1  # upper
    expected += len(cracker.YEARS)  # years
    expected += len(cracker.NUMBERS)  # numbers
    expected += 1  # leet
    expected += len(cracker.SYMBOL_SUFFIXES)  # symbols
    assert cracker.variants_per_word(muts) == expected

# ---- generate_dictionary ----

def test_generate_dictionary_plain():
    # Create a temp wordlist
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            f.write('apple\nbanana\ncherry\n')
        gen = cracker.generate_dictionary(wl, 0, 1, False)
        result = list(gen)
        assert result == ['apple', 'banana', 'cherry']
    finally:
        shutil.rmtree(tmpdir)

def test_generate_dictionary_with_mutations():
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            f.write('test\n')
        gen = cracker.generate_dictionary(wl, 0, 1, ['capitalize', 'upper'])
        result = list(gen)
        assert 'test' in result
        assert 'Test' in result
        assert 'TEST' in result
        assert len(result) == 3
    finally:
        shutil.rmtree(tmpdir)

def test_generate_dictionary_leet():
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            f.write('password\n')
        gen = cracker.generate_dictionary(wl, 0, 1, ['leet'])
        result = list(gen)
        assert 'password' in result
        assert 'p@$$w0rd' in result  # a->@, e->3, i->1, o->0, s->$
    finally:
        shutil.rmtree(tmpdir)

def test_generate_dictionary_worker_chunking():
    """With 2 workers, each gets half the words."""
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            for i in range(10):
                f.write(f'word{i}\n')
        w0 = list(cracker.generate_dictionary(wl, 0, 2, False))
        w1 = list(cracker.generate_dictionary(wl, 1, 2, False))
        # No overlap
        assert set(w0).isdisjoint(set(w1))
        # All words covered
        assert len(w0) + len(w1) == 10
    finally:
        shutil.rmtree(tmpdir)

def test_generate_dictionary_skip():
    """Skip parameter for resume support."""
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            f.write('a\nb\nc\nd\ne\n')
        gen = cracker.generate_dictionary(wl, 0, 1, False, skip=2)
        result = list(gen)
        # Should skip first 2 variants (a, b) and yield c, d, e
        assert result == ['c', 'd', 'e']
    finally:
        shutil.rmtree(tmpdir)

# ---- generate_bruteforce ----

def test_generate_bruteforce_single_char():
    gen = cracker.generate_bruteforce('ab', 1, 1, 0, 1)
    result = list(gen)
    assert set(result) == {'a', 'b'}

def test_generate_bruteforce_range():
    gen = cracker.generate_bruteforce('ab', 1, 2, 0, 1)
    result = list(gen)
    assert set(result) == {'a', 'b', 'aa', 'ab', 'ba', 'bb'}

def test_generate_bruteforce_worker_chunking():
    w0 = list(cracker.generate_bruteforce('abc', 1, 1, 0, 2))
    w1 = list(cracker.generate_bruteforce('abc', 1, 1, 1, 2))
    assert set(w0).isdisjoint(set(w1))
    assert len(w0) + len(w1) == 3

# ---- generate_mask ----

def test_generate_mask_simple():
    gen = cracker.generate_mask('?d?d', 0, 1)
    result = list(gen)
    assert len(result) == 100  # 10 * 10
    assert '00' in result
    assert '99' in result

def test_generate_mask_literal():
    gen = cracker.generate_mask('abc', 0, 1)
    result = list(gen)
    assert result == ['abc']

def test_generate_mask_mixed():
    gen = cracker.generate_mask('?l?d', 0, 1)
    result = list(gen)
    assert len(result) == 260  # 26 * 10
    assert 'a0' in result
    assert 'z9' in result

def test_generate_mask_worker_chunking():
    w0 = list(cracker.generate_mask('?d', 0, 2))
    w1 = list(cracker.generate_mask('?d', 1, 2))
    assert set(w0).isdisjoint(set(w1))
    assert len(w0) + len(w1) == 10

# ---- generate_passwordlist ----

def test_generate_passwordlist_plain():
    passwords = ['secret', 'admin', 'root']
    gen = cracker.generate_passwordlist(passwords, 0, 1)
    assert list(gen) == passwords

def test_generate_passwordlist_worker_chunking():
    passwords = ['a', 'b', 'c', 'd']
    w0 = list(cracker.generate_passwordlist(passwords, 0, 2))
    w1 = list(cracker.generate_passwordlist(passwords, 1, 2))
    assert set(w0).isdisjoint(set(w1))
    assert len(w0) + len(w1) == 4

# ---- estimate_total ----

def test_estimate_total_dictionary():
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            f.write('a\nb\nc\n')
        config = {'mode': 'dictionary', 'wordlistPath': wl, 'mutations': False}
        assert cracker.estimate_total(config) == 3
    finally:
        shutil.rmtree(tmpdir)

def test_estimate_total_dictionary_with_mutations():
    tmpdir = tempfile.mkdtemp()
    try:
        wl = os.path.join(tmpdir, 'wl.txt')
        with open(wl, 'w') as f:
            f.write('a\nb\n')
        config = {'mode': 'dictionary', 'wordlistPath': wl, 'mutations': ['capitalize', 'upper']}
        # 2 words * 3 variants each = 6
        assert cracker.estimate_total(config) == 6
    finally:
        shutil.rmtree(tmpdir)

def test_estimate_total_bruteforce():
    config = {'mode': 'bruteforce', 'charsets': ['lower'], 'minLength': 1, 'maxLength': 2}
    # 26 + 26^2 = 26 + 676 = 702
    assert cracker.estimate_total(config) == 702

def test_estimate_total_mask():
    config = {'mode': 'mask', 'mask': '?d?d?d'}
    # 10 * 10 * 10 = 1000
    assert cracker.estimate_total(config) == 1000

def test_estimate_total_passwordlist():
    config = {'mode': 'passwordlist', 'passwords': ['a', 'b', 'c', 'd', 'e']}
    assert cracker.estimate_total(config) == 5

def test_estimate_total_unknown_mode():
    config = {'mode': 'unknown'}
    assert cracker.estimate_total(config) == 0

# ---- checkpoint functions ----

def test_checkpoint_path():
    p = cracker.checkpoint_path('/tmp/cp', 0)
    assert p == os.path.join('/tmp/cp', 'worker-0.json')

def test_read_checkpoint_nonexistent():
    assert cracker.read_checkpoint(None, 0) == 0
    assert cracker.read_checkpoint('/nonexistent/dir', 0) == 0

def test_save_and_read_checkpoint():
    tmpdir = tempfile.mkdtemp()
    try:
        cracker.save_checkpoint(tmpdir, 0, 42)
        assert cracker.read_checkpoint(tmpdir, 0) == 42
    finally:
        shutil.rmtree(tmpdir)