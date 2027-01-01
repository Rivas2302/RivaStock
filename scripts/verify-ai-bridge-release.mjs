// Verify a distribution artifact against an independently trusted public key.
// This command never signs, publishes or installs a release.
import { createHash, createPublicKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstat, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractPackage, verifyManifest, verifyPackage } from '../tools/rivastock-ai-bridge/windows/update-core.mjs';

const fingerprint=key=>createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const rootFiles=['package.json','npm-shrinkwrap.json','.env.example','README.md','tsconfig.json'];
const embeddedKey='windows/trusted-update-key.pem';
async function sourceFiles(root,packaged=false) {
  const files=[];
  async function visit(relative) {
    for(const entry of await readdir(join(root,relative),{withFileTypes:true})) {
      const path=relative+'/'+entry.name;
      if(path===embeddedKey) continue;
      if(entry.isDirectory()) await visit(path);
      else if(entry.isFile()) files.push(path);
      else throw new Error('source_link_or_special_file');
    }
  }
  if(packaged) {
    for(const entry of await readdir(root,{withFileTypes:true})) {
      if(rootFiles.includes(entry.name)&&entry.isFile()) files.push(entry.name);
      else if(['src','windows'].includes(entry.name)&&entry.isDirectory()) await visit(entry.name);
      else throw new Error('unexpected_package_file');
    }
  } else {
    for(const path of [...rootFiles,'src','windows']) {
      const info=await lstat(join(root,path));
      if(rootFiles.includes(path)?!info.isFile():!info.isDirectory()) throw new Error('source_link_or_special_file');
    }
    files.push(...rootFiles);
    await visit('src');await visit('windows');
  }
  return files.sort();
}
function candidateIdentity(source,expected) {
  const git=(...args)=>{
    const result=spawnSync('git',['-C',source,...args],{encoding:'utf8',windowsHide:true});
    if(result.status!==0) throw new Error('candidate_git_unavailable');
    return result.stdout.trim();
  };
  const commit=git('rev-parse','HEAD');
  if(!/^[a-f0-9]{40}$/.test(commit)||(expected&&expected!==commit)) throw new Error('candidate_commit_mismatch');
  if(git('status','--porcelain','--untracked-files=all')) throw new Error('candidate_tree_dirty');
  return {commit,prefix:git('rev-parse','--show-prefix')};
}
async function verifySource(destination,source,identity) {
  const expected=await sourceFiles(source),actual=await sourceFiles(destination,true);
  if(JSON.stringify(expected)!==JSON.stringify(actual)) throw new Error('package_file_list_mismatch');
  for(const path of expected) {
    // Compare against Git blobs so Windows checkout line endings cannot change the result.
    let original;
    if(identity) {
      const blob=spawnSync('git',['-C',source,'show',identity.commit+':'+identity.prefix+path],
        {windowsHide:true,maxBuffer:16*1024*1024});
      if(blob.status!==0) throw new Error('candidate_blob_missing');
      original=blob.stdout;
    } else original=await readFile(join(source,path));
    if(digest(original)!==digest(await readFile(join(destination,path))))
      throw new Error('package_source_mismatch');
  }
  return expected.length;
}
export async function verifyRelease(manifestFile,packageFile,publicKeyFile,expectedVersion,sourceDirectory,identity) {
  if(!/^\d+\.\d+\.\d+$/.test(expectedVersion??'')) throw new Error('invalid_expected_version');
  if((await stat(publicKeyFile)).size>16384||(await stat(manifestFile)).size>65536)
    throw new Error('metadata_too_large');
  const publicKey=await readFile(publicKeyFile);
  if(!publicKey.toString('utf8').includes('-----BEGIN PUBLIC KEY-----')) throw new Error('public_key_required');
  const envelope=JSON.parse(await readFile(manifestFile,'utf8'));
  // The placeholder origin is used solely for the manifest URL constraints.
  const manifest=verifyManifest(envelope,publicKey,
    'https://artifact.invalid/downloads/rivastock-ai-bridge-manifest.json','0.0.0');
  if(!manifest||manifest.version!==expectedVersion) throw new Error('version_mismatch');
  if((await stat(packageFile)).size!==manifest.bytes) throw new Error('package_size_mismatch');
  const bytes=await readFile(packageFile);verifyPackage(bytes,manifest);
  const temp=await mkdtemp(join(tmpdir(),'riva-release-verify-'));
  try {
    const destination=join(temp,'package');await extractPackage(bytes,destination);
    const pkg=JSON.parse(await readFile(join(destination,'package.json'),'utf8'));
    if(pkg.name!=='rivastock-ai-bridge'||pkg.version!==expectedVersion) throw new Error('package_identity_mismatch');
    const embedded=await readFile(join(destination,'windows','trusted-update-key.pem'));
    if(fingerprint(embedded)!==fingerprint(publicKey)) throw new Error('embedded_key_mismatch');
    const sourceFilesVerified=sourceDirectory?await verifySource(destination,sourceDirectory,identity):null;
    return {status:'passed',version:expectedVersion,bytes:bytes.length,sha256:manifest.sha256,
      public_key_sha256:fingerprint(publicKey),source_files_verified:sourceFilesVerified};
  } finally {await rm(temp,{recursive:true,force:true,maxRetries:3,retryDelay:200});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(![4,5,6].includes(args.length)) {console.error('Uso: node scripts/verify-ai-bridge-release.mjs MANIFEST PACKAGE TRUSTED_PUBLIC_KEY VERSION [SOURCE_DIRECTORY] [COMMIT]');process.exitCode=2;}
  else try {
    const source=args[4]??fileURLToPath(new URL('../tools/rivastock-ai-bridge/',import.meta.url));
    const identity=candidateIdentity(source,args[5]);
    const result=await verifyRelease(...args.slice(0,4),source,identity);
    if(candidateIdentity(source,args[5]).commit!==identity.commit) throw new Error('candidate_commit_changed');
    console.log(JSON.stringify({...result,source_commit:identity.commit},null,2));
  }
  catch {console.error('El artefacto no superó la verificación de versión, firma, contenido o clave.');process.exitCode=1;}
}
