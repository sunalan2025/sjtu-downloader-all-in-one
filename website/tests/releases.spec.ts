import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {describe,it,expect} from 'vitest'
import metadata from '../src/data/release-metadata.json'
import {detectClientOS} from '../src/utils/osDetector'
import {resolveDownloadLink} from '../src/utils/releaseInfo'
import {channelForRelease,newerVersion,normalizeRelease,parseChecksums} from '../src/utils/release-model.mjs'
import {syncReleaseMetadata} from '../scripts/fetch-release-metadata.mjs'

describe('platform download recommendations',()=>{
 it('gives Android browsers the independently versioned APK, even when their UA says Linux',()=>{
  const ua='Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36'
  const link=resolveDownloadLink(detectClientOS(ua))
  expect(link.url).toBe(metadata.android.assets.find(a=>a.platform==='android')!.url)
  expect(link.url).not.toContain('AppImage')
 })
 it('does not recommend arm64 ZIP files for an Intel Mac or ambiguous Mac browser',()=>{
  const armOnly={...metadata.desktop,assets:metadata.desktop.assets.filter(a=>a.platform!=='mac'||a.arch==='arm64')}
  expect(resolveDownloadLink({os:'mac',arch:'x64'},armOnly).url).toBe('#downloads')
  expect(resolveDownloadLink(detectClientOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).url).toBe('#downloads')
  const arm=resolveDownloadLink({os:'mac',arch:'arm64'})
  expect(arm.url).toMatch(/mac-arm64\.dmg$/)
 })
 it('does not offer an x86_64 Linux binary to an ARM device',()=>{
  const x64Only={...metadata.desktop,assets:metadata.desktop.assets.filter(a=>a.platform!=='linux'||a.arch==='x64')}
  expect(resolveDownloadLink(detectClientOS('Mozilla/5.0 (X11; Linux aarch64)'),x64Only).url).toBe('#downloads')
  expect(resolveDownloadLink(detectClientOS('Mozilla/5.0 (X11; Linux x86_64)')).url).toMatch(/x86_64\.AppImage$/)
 })
 it('keeps uncertain desktop architectures manual and recognizes iPad desktop mode',()=>{
  expect(resolveDownloadLink(detectClientOS('Mozilla/5.0 (Windows NT 6.1)')).url).toBe('#downloads')
  expect(detectClientOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',5).os).toBe('ios')
 })
 it('recognizes iOS before the Mac text inside its user agent',()=>{
  expect(detectClientOS('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)').os).toBe('ios')
  expect(resolveDownloadLink({os:'windows',arch:'x64'}).url).toMatch(/win-x64\.exe$/)
 })
})

describe('release metadata integrity',()=>{
 it('separates channels and excludes drafts and previews',()=>{
  expect(channelForRelease({tag_name:'android-v0.5.12-beta',prerelease:true})).toBeNull()
  expect(channelForRelease({tag_name:'v3.0.0',draft:true})).toBeNull()
  expect(channelForRelease({tag_name:'v2.5.3'})).toBe('desktop')
  expect(channelForRelease({tag_name:'android-v1.0.0'})).toBe('android')
  expect(newerVersion({tag_name:'v2.10.0'},{tag_name:'v2.9.9'})).toBeGreaterThan(0)
 })
 it('only publishes actual installer assets and identifies the architecture from the filename',()=>{
  const tag='v2.5.3',filename='sjtu-course-downloader-2.5.3-mac-arm64.zip'
  const url='https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/'+tag+'/'+filename
  const data=normalizeRelease({tag_name:tag,published_at:'2026-10-31',assets:[{name:filename,browser_download_url:url,size:123}]})
  expect(data.assets).toHaveLength(1)
  expect(data.assets[0].arch).toBe('arm64')
  expect(data.assets[0].sha256).toBe('')
  expect(()=>normalizeRelease({tag_name:tag,assets:[{name:filename,browser_download_url:'https://example.com/fake.zip',size:123}]})).toThrow()
 })
 it('parses real checksums without inventing missing ones',()=>{
  const hash='a'.repeat(64)
  expect(parseChecksums(hash+' *example.apk\ninvalid fake.exe\n'+hash+' ../other.apk')).toEqual({'example.apk':hash})
  for(const channel of [metadata.desktop,metadata.android]){
   expect(channel.assets.length).toBeGreaterThan(0)
   for(const asset of channel.assets){expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);expect(asset.url).toContain('/'+channel.tagName+'/')}
  }
 })
})

describe('release metadata sync strictness',()=>{
 it('keeps existing metadata when offline in non-strict mode, but throws in strict mode',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sjtu-sync-test-'))
  const target=pathToFileURL(path.join(dir,'release-metadata.json'))
  try{
   await fs.writeFile(target,JSON.stringify(metadata,null,2))
   const kept=await syncReleaseMetadata({target,strict:false,request:async()=>{throw new Error('offline')}})
   expect(kept).toEqual(metadata)
   await expect(syncReleaseMetadata({target,strict:true,request:async()=>{throw new Error('offline')}})).rejects.toThrow(/strict mode/i)
  }finally{
   await fs.rm(dir,{recursive:true,force:true})
  }
 })
 it('mirrors release metadata with releaseNotes to publicTarget for desktop auto-update clients',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sjtu-sync-pub-'))
  const target=pathToFileURL(path.join(dir,'data-release.json'))
  const publicTarget=pathToFileURL(path.join(dir,'public-release.json'))
  try{
   await fs.writeFile(target,JSON.stringify(metadata,null,2))
   const hash='c'.repeat(64)
   await syncReleaseMetadata({
    target,
    publicTarget,
    strict:true,
    request:async(url)=>{
     if(url.endsWith('SHA256SUMS.txt'))return `${hash} *sjtu-course-downloader-2.5.7-win-x64.exe\n${hash} *SJTU-Downloader-Android-v1.0.2.apk\n`
     return [
      {tag_name:'v2.5.7',published_at:'2026-12-17T12:00:00Z',body:'修复自动更新链路',assets:[{name:'SHA256SUMS.txt',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/v2.5.7/SHA256SUMS.txt',size:10},{name:'sjtu-course-downloader-2.5.7-win-x64.exe',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/v2.5.7/sjtu-course-downloader-2.5.7-win-x64.exe',size:123}]},
      {tag_name:'android-v1.0.2',published_at:'2026-12-15T12:55:29Z',assets:[{name:'SHA256SUMS.txt',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/android-v1.0.2/SHA256SUMS.txt',size:10},{name:'SJTU-Downloader-Android-v1.0.2.apk',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/android-v1.0.2/SJTU-Downloader-Android-v1.0.2.apk',size:456}]}
     ]
    }
   })
   const mirrored=JSON.parse(await fs.readFile(publicTarget,'utf8'))
   expect(mirrored.desktop.version).toBe('2.5.7')
   expect(mirrored.desktop.releaseNotes).toBe('修复自动更新链路')
   expect(mirrored.desktop.assets[0].sha256).toBe(hash)
  }finally{
   await fs.rm(dir,{recursive:true,force:true})
  }
 })
 it('throws in strict mode when a release channel is missing or checksum download fails',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sjtu-sync-test-'))
  const target=pathToFileURL(path.join(dir,'release-metadata.json'))
  try{
   await fs.writeFile(target,JSON.stringify(metadata,null,2))
   await expect(syncReleaseMetadata({
    target,
    strict:true,
    request:async()=>[{tag_name:'v2.5.4',published_at:'2026-12-13T14:56:40Z',assets:[{name:'sjtu-course-downloader-2.5.4-win-x64.exe',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/v2.5.4/sjtu-course-downloader-2.5.4-win-x64.exe',size:123}]}]
   })).rejects.toThrow(/No stable android release/i)
   await expect(syncReleaseMetadata({
    target,
    strict:true,
    request:async(url)=>{
     if(url.endsWith('SHA256SUMS.txt'))throw new Error('HTTP 502')
     return [
      {tag_name:'v2.5.4',published_at:'2026-12-13T14:56:40Z',assets:[{name:'SHA256SUMS.txt',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/v2.5.4/SHA256SUMS.txt',size:10},{name:'sjtu-course-downloader-2.5.4-win-x64.exe',browser_download_url:'https://github.com/sunalan2025/sjtu-downloader-all-in-one/releases/download/v2.5.4/sjtu-course-downloader-2.5.4-win-x64.exe',size:123}]}
     ]
    }
   })).rejects.toThrow(/Failed to sync desktop release/i)
  }finally{
   await fs.rm(dir,{recursive:true,force:true})
  }
 })
})
