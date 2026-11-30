"""Stage Gecko's pinned x64 Windows App SDK DLLs (not the build or developer SDK)."""
from io import BytesIO
from pathlib import Path
import shutil
import tempfile
import urllib.request
from zipfile import ZipFile

from release import WORK, verify

URL = 'https://aka.ms/windowsappsdk/2.5/2.5.1/Microsoft.WindowsAppRuntime.Redist.2.5.zip'
SHA256 = '3c6d3b4d80a194bb4f9a9a91e00f074b7d539929ab53fb7dde3ef9d8a21ddbb4'
DLLS = ('CoreMessagingXP.dll', 'marshal.dll', 'Microsoft.InputStateManager.dll',
        'Microsoft.Internal.FrameworkUdk.dll', 'Microsoft.UI.Composition.OSSupport.dll',
        'Microsoft.UI.Input.dll', 'Microsoft.UI.Windowing.Core.dll', 'Microsoft.UI.Windowing.dll',
        'Microsoft.WindowsAppRuntime.dll', 'Microsoft.WindowsAppRuntime.Insights.Resource.dll')


def stage():
    WORK.mkdir(exist_ok=True)
    archive = WORK / 'windowsappsdk-2.5.1.zip'
    if not archive.is_file():
        with tempfile.TemporaryDirectory(dir=WORK) as tmp:
            pending = Path(tmp) / archive.name
            urllib.request.urlretrieve(URL, pending)
            verify(pending, SHA256)
            pending.replace(archive)
    else:
        verify(archive, SHA256)
    output = WORK / 'winappsdk-x64-2.5.1'
    output.mkdir(exist_ok=True)
    if set(p.name for p in output.iterdir()) - set(DLLS):
        raise ValueError(f'Unexpected files in {output}; refusing to package them.')
    with ZipFile(archive) as redist, ZipFile(BytesIO(redist.read('MSIX/win10-x64/Microsoft.WindowsAppRuntime.2.msix'))) as msix:
        for name in DLLS:
            with msix.open(name) as src, (output / name).open('wb') as dest:
                shutil.copyfileobj(src, dest)
    return output
