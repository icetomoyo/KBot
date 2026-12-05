import koffi from 'koffi';

const user = koffi.load('user32.dll');
const shell = koffi.load('shell32.dll');
const systemClipboard = {
  available: user.func('int __stdcall IsClipboardFormatAvailable(unsigned int format)'),
  open: user.func('int __stdcall OpenClipboard(void *window)'),
  close: user.func('int __stdcall CloseClipboard()'),
  get: user.func('void * __stdcall GetClipboardData(unsigned int format)'),
};
const query = shell.func('unsigned int __stdcall DragQueryFileW(void *drop, unsigned int index, void *buffer, unsigned int chars)');
const CF_HDROP = 15;

export function readFileDropList(clipboard = systemClipboard) {
  if (!clipboard.available(CF_HDROP) || !clipboard.open(null)) return [];
  try {
    const drop = clipboard.get(CF_HDROP);
    if (!drop) return [];
    const paths = [];
    const count = query(drop, 0xffffffff, null, 0);
    for (let i = 0; i < count; i++) {
      const length = query(drop, i, null, 0);
      if (!length || length > 32767) continue;
      const buffer = Buffer.alloc((length + 1) * 2);
      const chars = query(drop, i, buffer, length + 1);
      if (chars) paths.push(buffer.toString('utf16le', 0, chars * 2));
    }
    return paths;
  } finally {
    clipboard.close();
  }
}
