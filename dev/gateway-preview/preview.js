import {mountGatewaySelector} from '/selector.js';

let nonce;
async function load() {
  const response=await fetch('/api/demo/state',{cache:'no-store'});
  if(!response.ok)throw Error('state');
  const data=await response.json();nonce=data.nonce;return data.state;
}
async function send(payload) {
  const response=await fetch('/api/demo/action',{method:'POST',cache:'no-store',
    headers:{'Content-Type':'application/json','X-Orq-Demo-Nonce':nonce},body:JSON.stringify(payload)});
  if(!response.ok)throw Error('action');
  return response.json();
}
mountGatewaySelector(document.querySelector('#gateway-root'),{load,send});
