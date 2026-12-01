import ctypes as ct
import hashlib
import os
import re
import time
from contextlib import contextmanager
from ctypes import wintypes as wt

EVENT = r'Local\Decupa.Resolve.Encerrar'
kernel = ct.WinDLL('kernel32', use_last_error=True)
kernel.CreateEventW.argtypes = (ct.c_void_p, wt.BOOL, wt.BOOL, wt.LPCWSTR)
kernel.CreateEventW.restype = wt.HANDLE
kernel.WaitForSingleObject.argtypes = (wt.HANDLE, wt.DWORD)
kernel.WaitForSingleObject.restype = wt.DWORD
kernel.CloseHandle.argtypes = (wt.HANDLE,)
kernel.GetShortPathNameW.argtypes = (wt.LPCWSTR, wt.LPWSTR, wt.DWORD)
kernel.GetShortPathNameW.restype = wt.DWORD
kernel.LocalFree.argtypes = (ct.c_void_p,)
kernel.LocalFree.restype = ct.c_void_p


@contextmanager
def session():
    ct.set_last_error(0)
    handle = kernel.CreateEventW(None, True, False, EVENT)
    if not handle:
        raise ct.WinError(ct.get_last_error())
    exists = ct.get_last_error() == 183
    try:
        yield None if exists else lambda: kernel.WaitForSingleObject(handle, 0) == 0
    finally:
        kernel.CloseHandle(handle)


class DataBlob(ct.Structure):
    _fields_ = [('size', wt.DWORD), ('data', ct.c_void_p)]


def password(folder, url, value=None):
    path = folder / ('conta-' + hashlib.sha256(url.encode()).hexdigest() + '.dpapi')
    if value is None and not path.is_file():
        return None
    data = value.encode() if value is not None else path.read_bytes()
    buffer = ct.create_string_buffer(data)
    source, result = DataBlob(len(data), ct.addressof(buffer)), DataBlob()
    crypt = ct.WinDLL('crypt32', use_last_error=True)
    operation = crypt.CryptProtectData if value is not None else crypt.CryptUnprotectData
    operation.argtypes = (ct.POINTER(DataBlob), ct.c_void_p, ct.c_void_p, ct.c_void_p, ct.c_void_p, wt.DWORD, ct.POINTER(DataBlob))
    operation.restype = wt.BOOL
    if not operation(ct.byref(source), None, None, None, None, 1, ct.byref(result)):
        raise OSError('Não consegui acessar a credencial protegida pelo Windows (DPAPI).')
    try:
        output = ct.string_at(result.data, result.size)
    finally:
        kernel.LocalFree(result.data)
    if value is None:
        return output.decode()
    folder.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix('.tmp')
    partial.write_bytes(output)
    replace(partial, path)


def lua_file_path(bridge):
    path = bridge.as_posix()
    try:
        data = path.encode(f'cp{kernel.GetACP()}')
    except UnicodeEncodeError:
        short = ct.create_unicode_buffer(32768)
        length = kernel.GetShortPathNameW(str(bridge), short, len(short))
        try:
            if not 0 < length < len(short):
                raise ValueError()
            data = short.value.replace('\\', '/').encode(f'cp{kernel.GetACP()}')
        except ValueError:
            raise RuntimeError('O Lua do Resolve não consegue ler o caminho do perfil nesta página de código do Windows.') from None
    return '"' + ''.join(chr(byte) if 32 <= byte < 127 and byte not in (34, 92) else f'\\{byte:03d}'
                         for byte in data) + '"'


def path_key(path):
    value = path.as_posix()
    return value[:1].upper() + value[1:] if value[1:2] == ':' else value


def replace(path, target=None):
    for attempt in range(20):
        try:
            return path.replace(target) if target else path.unlink(missing_ok=True)
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.05)


def request_name(name):
    return re.fullmatch(r'[0-9a-f]{32} abrir .+\.csv', name)


def discard(path):
    try:
        path.unlink(missing_ok=True)
    except PermissionError:
        pass


def owns(path, header):
    if path.is_symlink() or not path.is_file():
        return False
    prefix = header.encode()
    with path.open('rb') as file:
        return file.readline(len(prefix) + 2).rstrip(b'\r\n') == prefix


def register(folder, entry_header, revision_header, staged):
    entry = folder / 'Decupa.lua'
    owned = owns(entry, entry_header)
    if staged and (entry.exists() or entry.is_symlink()) and not owned:
        raise FileExistsError(f'Já existe um script não gerenciado em "{entry}". O instalador não o substituiu.')
    for revision in folder.glob('Decupa - *.lua'):
        if re.search(r' r[0-9]+\.lua$', revision.name) and owns(revision, revision_header):
            replace(revision)
    if staged:
        path, script = staged
        path.write_text(script, encoding='utf-8')
    elif owned:
        replace(entry)
