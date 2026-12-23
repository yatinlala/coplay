"""Runs JavaScript from stdin in the daemon. Usage: echo 'return peacock().length' | python3 cdp.py"""
import os, socket, sys
s = socket.socket(socket.AF_UNIX)
s.connect(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sock'))
s.sendall(sys.stdin.read().encode()); s.shutdown(socket.SHUT_WR)
while d := s.recv(65536): sys.stdout.buffer.write(d)
print()
