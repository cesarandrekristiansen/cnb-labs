# Lager data.enc fra lab.json.gz. Bruk: CNB_LAB_KODE=... python3 verktoy/lag_data.py lab.json.gz data.enc
import os, sys, hashlib
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
SALT = bytes.fromhex('c7a1e95b3f0d4a6e8b2c1d7f9e0a3b5c')  # fast salt: ikke endre, ellers må koden skrives inn på nytt
kode = os.environ['CNB_LAB_KODE']
key = hashlib.pbkdf2_hmac('sha256', kode.encode(), SALT, 250000, 32)
raw = open(sys.argv[1], 'rb').read()
iv = os.urandom(12)
open(sys.argv[2], 'wb').write(SALT + iv + AESGCM(key).encrypt(iv, raw, None))
