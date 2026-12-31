// Verify a distribution artifact against an independently trusted public key.
// This command never signs, publishes or installs a release.
import { createHash, createPublicKey } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractPackage, verifyManifest, verifyPackage } from '../tools/rivastock-ai-bridge/windows/update-core.mjs';

const fingerprint=key=>createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');
export async function verifyRelease(manifestFile,packageFile,publicKeyFile,expectedVersion) {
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
    return {status:'passed',version:expectedVersion,bytes:bytes.length,sha256:manifest.sha256,
      public_key_sha256:fingerprint(publicKey)};
  } finally {await rm(temp,{recursive:true,force:true,maxRetries:3,retryDelay:200});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(args.length!==4) {console.error('Uso: node scripts/verify-ai-bridge-release.mjs MANIFEST PACKAGE TRUSTED_PUBLIC_KEY VERSION');process.exitCode=2;}
  else try {console.log(JSON.stringify(await verifyRelease(...args),null,2));}
  catch {console.error('El artefacto no superó la verificación de versión, firma, contenido o clave.');process.exitCode=1;}
}
