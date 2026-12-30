import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localDockerSocket, loopbackCreate, startDockerLoopbackProxy } from './ai-docker-loopback-proxy.mjs';

function call(socketPath, method, path, body) {
  return new Promise((resolve, reject) => {
    const req=request({socketPath,method,path,headers:body?{'content-type':'application/json'}:{}},res=>{
      let data='';res.setEncoding('utf8');res.on('data',chunk=>data+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,body:data}));
    });
    req.setTimeout(8000,()=>req.destroy(new Error('docker_proxy_test_timeout:'+path)));
    req.on('error',reject);req.end(body);
  });
}

test('only local Docker endpoints are accepted',()=>{
  assert.equal(localDockerSocket('npipe:////./pipe/dockerDesktopLinuxEngine'),'\\\\.\\pipe\\dockerDesktopLinuxEngine');
  for(const endpoint of ['tcp://127.0.0.1:2375','npipe:////server/pipe/docker','npipe:////./pipe/../docker','unix://remote/socket'])
    assert.throws(()=>localDockerSocket(endpoint));
});

test('create binds every port explicitly and rejects unsafe or ambiguous requests',()=>{
  const body={HostConfig:{NetworkMode:'riva-ai',PortBindings:{
    '54321/tcp':[{HostIp:'',HostPort:'54321'},{HostIp:'::',HostPort:'54321'}],
    '54322/udp':[{HostPort:''}]
  }}};
  loopbackCreate(body);
  assert.ok(Object.values(body.HostConfig.PortBindings).flat().every(b=>b.HostIp==='127.0.0.1'));
  for(const host of [
    {PublishAllPorts:true},{NetworkMode:'host'},{NetworkMode:'container:other'},{Privileged:true},
    {PidMode:'host'},{Binds:['/var/run/docker.sock:/var/run/docker.sock']},{Devices:[{}]},
    {portbindings:{}},{PortBindings:{'54321/tcp':[{HostIp:'192.168.1.1'}]}},
    {PortBindings:{'54321/tcp':[{hostip:'0.0.0.0'}]}},{PortBindings:{'54321/tcp':null}}
  ]) assert.throws(()=>loopbackCreate({HostConfig:host}));
  assert.throws(()=>loopbackCreate({HostConfig:{},hostconfig:{}}));
  const network={id:'b'.repeat(64),name:'riva-ai-1234'};
  assert.throws(()=>loopbackCreate({HostConfig:{NetworkMode:'bridge'}},network));
  assert.throws(()=>loopbackCreate({HostConfig:{}},network));
  assert.doesNotThrow(()=>loopbackCreate({HostConfig:{NetworkMode:network.id}},network));
});

test('proxy forwards through a local socket and blocks bypass routes before reaching the daemon',{timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'riva-proxy-test-'));
  const name='riva-test-'+randomUUID();
  const socket=process.platform==='win32'?'\\\\.\\pipe\\'+name:join(dir,'docker.sock');
  const endpoint=process.platform==='win32'?'npipe:////./pipe/'+name:'unix://'+socket;
  const seen=[];
  const daemonSockets=new Set();
  let reportedIp='127.0.0.1';
  let pendingWait=null;
  const containerId='a'.repeat(64);
  const execId='c'.repeat(64);
  const network={id:'b'.repeat(64),name:'riva-ai-1234',project:'riva-ai-0123456789abcdef'};
  const daemon=createServer((req,res)=>{
    let body='';req.setEncoding('utf8');req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      seen.push({path:req.url,body});
      res.setHeader('content-type','application/json');
      if(req.url.includes('/containers/create')) {res.writeHead(201);res.end(JSON.stringify({Id:containerId}));}
      else if(req.url.includes('/containers/') && req.url.endsWith('/exec')) {res.writeHead(201);res.end(JSON.stringify({Id:execId}));}
      else if(req.url.includes('/containers/') && req.url.endsWith('/json')) res.end(JSON.stringify({Id:containerId,
        NetworkSettings:{Networks:{test:{NetworkID:network.id}},Ports:{'80/tcp':[{HostIp:reportedIp,HostPort:'8080'}]}}}));
      else if(req.url.includes('/wait')) {pendingWait=res;res.writeHead(200,{'content-type':'application/json'});res.flushHeaders();}
      else if(req.url.includes('/start') || req.url.includes('/stop')) {
        if(pendingWait) {pendingWait.end('{"StatusCode":0}');pendingWait=null;}
        res.writeHead(204);res.end();
      }
      else {res.writeHead(201);res.end('{}');}
    });
  });
  daemon.on('connection',socket=>{daemonSockets.add(socket);socket.on('close',()=>daemonSockets.delete(socket));});
  daemon.on('upgrade',(req,socket,head)=>{
    let body=head;
    const length=Number(req.headers['content-length']??0);
    const finish=()=>{
      if(body.length<length) return;
      socket.removeListener('data',receive);
      seen.push({path:req.url,body:body.subarray(0,length).toString()});
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\nready');
    };
    const receive=chunk=>{body=Buffer.concat([body,chunk]);finish();};
    socket.on('error',()=>{});
    if(body.length>=length) finish(); else socket.on('data',receive);
  });
  let proxy;
  try {
    try { await new Promise((resolve,reject)=>{daemon.once('error',reject);daemon.listen(socket,resolve);}); }
    catch (error) {
      if (error.code==='EPERM' && !process.env.CI) { t.skip('Local socket creation is denied by this sandbox'); return; }
      throw error;
    }
    proxy=await startDockerLoopbackProxy(endpoint,dir,Object.fromEntries(
      ['PATH','Path','SystemRoot','ComSpec','PATHEXT','HOME','USERPROFILE','TEMP','TMP'].flatMap(k=>process.env[k]?[[k,process.env[k]]]:[])),network);
    const proxySocket=localDockerSocket(proxy.endpoint);
    const created=await call(proxySocket,'POST','/v1.47/containers/create?name=test',
      JSON.stringify({HostConfig:{NetworkMode:'b'.repeat(64),PortBindings:{'80/tcp':[{HostIp:'',HostPort:'8080'}]}}}));
    assert.equal(created.status,201);
    assert.equal(JSON.parse(seen[0].body).HostConfig.PortBindings['80/tcp'][0].HostIp,'127.0.0.1');
    assert.equal((await call(proxySocket,'GET','/v1.47/version')).status,201);
    // Docker CLI registers a wait before starting the container. Its headers
    // must arrive while the response body is still pending.
    const waitBody=await new Promise((resolve,reject)=>{
      const req=request({socketPath:proxySocket,method:'POST',path:'/v1.47/containers/'+containerId+'/wait'},res=>{
        const body=new Promise((done,fail)=>{let data='';res.on('data',part=>data+=part);res.on('end',()=>done(data));res.on('error',fail);});
        resolve({body});
      });
      req.setTimeout(8000,()=>req.destroy(new Error('wait_headers_timeout')));
      req.on('error',reject);req.end();
    });
    assert.equal((await call(proxySocket,'POST','/v1.47/containers/'+containerId+'/start')).status,204);
    assert.equal(await waitBody.body,'{"StatusCode":0}');
    assert.equal((await call(proxySocket,'POST','/v1.47/containers/'+containerId.slice(0,12)+'/stop')).status,204);
    assert.ok(seen.some(item=>item.path.includes('/containers/'+containerId+'/stop')));
    reportedIp='0.0.0.0';
    assert.equal((await call(proxySocket,'POST','/v1.47/containers/'+containerId+'/start')).status,502);
    assert.ok(seen.some(item=>item.path.includes('/stop?t=0')));
    reportedIp='127.0.0.1';
    assert.equal((await call(proxySocket,'POST','/v1.47/containers/'+containerId+'/exec','{}')).status,201);
    await new Promise((resolve,reject)=>{
      const body='{"Detach":false,"Tty":false}';
      const req=request({socketPath:proxySocket,method:'POST',path:'/v1.47/exec/'+execId+'/start',
        headers:{connection:'Upgrade',upgrade:'tcp','content-length':Buffer.byteLength(body)}});
      req.on('upgrade',(_res,socket,head)=>{
        let received=head.toString();
        const check=()=>{if(received.length>=5){socket.destroy();received==='ready'?resolve():reject(new Error('bad_upgrade'));}};
        socket.on('data',chunk=>{received+=chunk.toString();check();});
        socket.on('error',reject);check();
      });
      req.setTimeout(8000,()=>req.destroy(new Error('docker_proxy_test_timeout:'+path)));
    req.on('error',reject);req.end(body);
    });
    assert.ok(seen.some(item=>item.path.includes('/exec/'+execId+'/start') && item.body.includes('Detach')));
    const filter=encodeURIComponent(JSON.stringify({label:['com.supabase.cli.project='+network.project]}));
    assert.equal((await call(proxySocket,'POST','/v1.47/containers/prune?filters='+filter)).status,201);
    for(const [method,path,body] of [
      ['POST','/v1.47/containers/create','{"HostConfig":{"PublishAllPorts":true}}'],
      ['POST','/v1.47/containers/create','invalid json'],
      ['POST','/v1.47/containers/foreign/start','{}'],['DELETE','/v1.47/containers/foreign',''],
      ['POST','/v1.47/containers/prune?filters=%7B%7D',''],
      ['POST','/v1.47/volumes/create','{"Name":"foreign","Labels":{}}'],
      ['POST','/v1.47/services/create','{}'],['POST','/v1.47/containers/../create','{}'],
      ['POST','/v1.47/plugins/create','{}']
    ]) assert.equal((await call(proxySocket,method,path,body)).status,403);
    assert.ok(!seen.some(item=>/foreign|services\/create|plugins\/create/.test(item.path)));
  } finally {
    if(proxy) await proxy.close();
    for (const socket of daemonSockets) socket.destroy();
    if (daemon.listening) await new Promise(resolve=>daemon.close(resolve));
    await rm(dir,{recursive:true,force:true});
  }
});
