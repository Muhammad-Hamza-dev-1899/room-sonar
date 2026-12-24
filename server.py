#!/usr/bin/env python3
"""Serves the app folder. Local-only unless --wifi is given."""

import argparse
import functools
import http.server
import pathlib
import socket
import ssl
import subprocess

HERE = pathlib.Path(__file__).resolve().parent


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass


def lan_address():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect(("192.0.2.1", 9))  # picks the outgoing interface, sends nothing
        return s.getsockname()[0]


def certificate(address):
    """Browsers only allow microphone access over https, so make a private certificate."""
    folder = HERE / "data"
    folder.mkdir(exist_ok=True)
    cert, key = folder / f"cert-{address}.pem", folder / f"key-{address}.pem"
    if not cert.exists():
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365",
             "-subj", "/CN=room-sonar", "-addext", f"subjectAltName=IP:{address}",
             "-keyout", str(key), "-out", str(cert)],
            check=True, capture_output=True)
        key.chmod(0o600)
    return cert, key


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--wifi", action="store_true", help="let phones on the same Wi-Fi open it, over https")
    args = parser.parse_args()

    handler = functools.partial(Handler, directory=str(HERE / "app"))
    host = "0.0.0.0" if args.wifi else "127.0.0.1"
    server = http.server.ThreadingHTTPServer((host, args.port), handler)
    if args.wifi:
        address = lan_address()
        cert, key = certificate(address)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        print(f"On your phone, open https://{address}:{args.port}")
        print("It will warn about the certificate, because this computer made it. Choose to continue.")
    else:
        print(f"Room Sonar is at http://localhost:{args.port}")
    print("Press Ctrl+C to stop.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
