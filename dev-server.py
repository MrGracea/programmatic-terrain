# dev-server.py —— 开发用的小服务器：禁止浏览器缓存，改完代码刷新就能看到
# 用法：python dev-server.py 8001
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8001
    handler = partial(NoCacheHandler, directory='.')
    print(f'http://localhost:{port}/  （已关闭缓存）')
    ThreadingHTTPServer(('127.0.0.1', port), handler).serve_forever()


if __name__ == '__main__':
    main()
