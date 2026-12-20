import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {channelForRelease,newerVersion,normalizeRelease} from '../src/utils/release-model.mjs'

const defaultTarget=new URL('../src/data/release-metadata.json',import.meta.url)
const defaultPublicTarget=new URL('../public/release-metadata.json',import.meta.url)
const repository='https://api.github.com/repos/sunalan2025/sjtu-downloader-all-in-one'

function buildHeaders(){
  const token=process.env.GH_TOKEN||process.env.GITHUB_TOKEN
  return {Accept:'application/vnd.github+json','User-Agent':'sjtu-website-build',...(token?{Authorization:`Bearer ${token}`}:{})}
}

async function defaultRequest(url,json=true){
  const response=await fetch(url,{headers:url.startsWith(repository)?buildHeaders():undefined,signal:AbortSignal.timeout(8000)})
  if(!response.ok)throw new Error(`HTTP ${response.status}`)
  return json?response.json():response.text()
}

/**
 * Sync desktop and android release metadata from GitHub Releases.
 * @param {{target?: string | URL, publicTarget?: string | URL | null, request?: (url: string, json?: boolean) => Promise<any>, strict?: boolean}} [options]
 */
export async function syncReleaseMetadata({
  target=defaultTarget,
  publicTarget=target===defaultTarget?defaultPublicTarget:null,
  request=defaultRequest,
  strict=process.argv.includes('--strict')||process.env.CI==='true'||process.env.STRICT_RELEASE_SYNC==='1'
}={}){
  const existing=JSON.parse(await fs.readFile(target,'utf8'))
  const writePublic=async data=>{
    if(!publicTarget)return
    const fsPath=publicTarget instanceof URL?fileURLToPath(publicTarget):path.resolve(publicTarget)
    await fs.mkdir(path.dirname(fsPath),{recursive:true})
    await fs.writeFile(fsPath,JSON.stringify(data,null,2)+'\n')
  }
  let releases
  try{
    releases=await request(repository+'/releases?per_page=100')
  }catch(error){
    if(strict)throw new Error(`Failed to fetch release list in strict mode: ${error.message}`)
    console.warn(`[release] Offline: keeping checked-in platform metadata (${error.message})`)
    await writePublic(existing)
    return existing
  }
  for(const channel of ['desktop','android']){
    const release=releases.filter(r=>channelForRelease(r)===channel).sort(newerVersion).at(-1)
    if(!release){
      if(strict)throw new Error(`No stable ${channel} release found in strict mode`)
      continue
    }
    try{
      const checksum=release.assets.find(a=>a.name==='SHA256SUMS.txt')
      const text=checksum?await request(checksum.browser_download_url,false):''
      existing[channel]=normalizeRelease(release,text)
      console.log(`[release] ${channel}: ${existing[channel].version}`)
    }catch(error){
      if(strict)throw new Error(`Failed to sync ${channel} release ${release.tag_name} in strict mode: ${error.message}`)
      console.warn(`[release] Keeping verified ${channel} metadata: ${error.message}`)
    }
  }
  await fs.writeFile(target,JSON.stringify(existing,null,2)+'\n')
  await writePublic(existing)
  return existing
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  await syncReleaseMetadata()
}
