"""Offline behavior checks; never imports the Resolve module."""
import importlib.util
import tempfile
import unittest
import subprocess
import sys
import json
import os
import fcntl
from pathlib import Path
spec = importlib.util.spec_from_file_location("delivery", Path(__file__).with_name("davinci-delivery.py"))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)

class API:
    def __init__(self, request):
        self.request=request; self.settings={}; self.events=[]; self.current=None
        self.fail=None; self.offset=0; self.source_offset=0; self.source_end_offset=0; self.path=request['assembly']['sources'][0]['path']
    def GetProjectManager(self): return self
    def GetCurrentProject(self): return self.current
    def GetName(self): return self.request['projectName']
    def CreateProject(self, name):
        self.events.append('create')
        if self.fail=='collision': return None
        self.current=self
        return self
    def LoadProject(self,name): self.events.append('load'); self.current=self; return self
    def SetSetting(self,k,v): self.settings[k]=v; return True
    def GetSetting(self,k): return self.settings[k]
    def GetMediaPool(self): return self
    def GetRootFolder(self): return self
    def AddSubFolder(self,parent,name): return self
    def MoveClips(self,clips,folder): return True
    def ImportTimelineFromFile(self,path):
        self.events.append('import'); return None if self.fail=='import' else self
    def GetStartFrame(self): return 86400
    def GetTrackCount(self,kind): return 1 if kind=='video' else 0
    def GetItemListInTrack(self,kind,index): return [self]
    def GetStart(self,*args): return 86400+self.offset
    def GetDuration(self,*args): return 24
    def GetSourceStartFrame(self): return self.source_offset
    def GetSourceEndFrame(self):
        source_rate=self.request['assembly']['sources'][0]['fps']
        timeline_rate=self.request['assembly']['fps']
        return self.source_offset + round(24 * source_rate['num']/source_rate['den'] / (timeline_rate['num']/timeline_rate['den'])) - 1 + self.source_end_offset
    def GetUniqueId(self): return 'created-project'
    def GetMediaPoolItem(self): return self
    def GetClipProperty(self,key): return self.path
    def AddMarker(self,*args): return self.fail!='marker'
    def SetCurrentTimeline(self,t): return True
    def SaveProject(self): self.events.append('save'); return self.fail!='save'
    def OpenPage(self,page): return True
    def ExportProject(self,name,path):
        if self.fail=='export': return False
        Path(path).write_bytes(b'drp'); return True
    def DeleteProject(self,*args): raise AssertionError('must never delete')

class Checks(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        media=Path(self.tmp.name)/'a.mp4'; media.write_bytes(b'media')
        otio=Path(self.tmp.name)/'timeline.otio'; otio.write_text('{}')
        self.r={'operationId':'test','projectId':'p','revision':1,'projectName':'P-r1-test','otioPath':str(otio),'assembly':{'fps':{'num':24000,'den':1001},'width':320,'height':240,'sources':[{'id':'a','path':str(media),'fps':{'num':24000,'den':1001}}],'tracks':[{'kind':'Video','name':'V1','clips':[{'sourceId':'a','sourceStartSeconds':0,'startFrame':0,'durationFrames':24}]}]},'handoff':[{'id':'n','sceneId':'s','description':'Title','destination':'Resolve','startFrame':0,'durationFrames':24}]}
        self.r['sourcePaths'] = {'a': str(media)}
        self.api=API(self.r)
    def test_live_bridge_lock_blocks_orphan_overlap(self):
        request=Path(self.tmp.name)/'request.json';request.write_text(json.dumps(self.r))
        with open(Path(tempfile.gettempdir())/f'decupa-resolve-bridge-{os.getuid()}.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            result=subprocess.run([sys.executable,str(Path(__file__).with_name('davinci-delivery.py')),'--request',str(request)],capture_output=True,text=True)
            self.assertEqual(result.returncode,1)
            self.assertIn('Outra ponte',result.stdout)
    def test_delivery(self):
        events=[]; self.r['drpPath']=str(Path(self.tmp.name)/'project.drp')
        result=d.deliver(self.r,self.api,events.append)
        self.assertTrue(result['verified']); self.assertEqual(self.api.events,['create','import','save'])
        self.assertLess([e['stage'] for e in events].index('created'),[e['stage'] for e in events].index('imported'))
    def test_errors(self):
        for failure in ['collision','import','marker','save','export']:
            with self.subTest(failure=failure):
                api=API(self.r); api.fail=failure
                self.r['drpPath']=str(Path(self.tmp.name)/'out.drp')
                with self.assertRaises(Exception): d.deliver(self.r,api,lambda e:None)
    def test_protect_current(self):
        self.api.current=object()
        with self.assertRaisesRegex(Exception,'feche'): d.deliver(self.r,self.api,lambda e:None)
        self.assertEqual(self.api.events,[])
    def test_positions_and_media(self):
        for attr,value in [('offset',1),('source_offset',2),('source_end_offset',5),('path','/missing')]:
            with self.subTest(attr=attr):
                api=API(self.r); setattr(api,attr,value)
                with self.assertRaises(Exception): d.deliver(self.r,api,lambda e:None)
                self.assertNotIn('save',api.events)
    def test_missing_published_source_does_not_create_project(self):
        self.r['sourcePaths'] = {}
        with self.assertRaisesRegex(RuntimeError, 'caminhos de mídia publicados no OTIO inválidos'):
            d.deliver(self.r, self.api, lambda e: None)
        self.assertEqual(self.api.events, [])
    def test_missing_published_file_does_not_create_project(self):
        self.r['sourcePaths']['a'] = str(Path(self.tmp.name) / 'alias.mp4')
        with self.assertRaisesRegex(RuntimeError, 'mídia publicada no OTIO ausente'):
            d.deliver(self.r, self.api, lambda e: None)
        self.assertEqual(self.api.events, [])
    def test_switch_before_save(self):
        def switched(t):
            self.api.current=object()
            return True
        self.api.SetCurrentTimeline=switched
        with self.assertRaisesRegex(Exception,'projeto atual mudou'): d.deliver(self.r,self.api,lambda e:None)
        self.assertNotIn('save',self.api.events)
    def test_different_source_rate(self):
        self.r['assembly']['sources'][0]['fps']={'num':60,'den':1}
        self.assertTrue(d.deliver(self.r,self.api,lambda e:None)['verified'])
    def test_reopen_does_not_import_or_save(self):
        self.r['mode']='open'
        result=d.deliver(self.r,self.api,lambda e:None)
        self.assertTrue(result['ok']);self.assertEqual(self.api.events,['load'])

def check_otio_request():
    unexpected_path = sys.argv.pop()
    request = json.loads(Path(sys.argv[2]).read_text())
    api = API(request)

    def import_timeline(path):
        otio = json.loads(Path(path).read_text())
        clip = otio['tracks']['children'][0]['children'][0]
        api.path = unexpected_path or clip['media_reference']['target_url']
        return api

    api.ImportTimelineFromFile = import_timeline
    d.connect = lambda: api
    return d.main()


if __name__ == '__main__':
    if sys.argv[1:2] == ['--request']:
        sys.exit(check_otio_request())
    unittest.main()
