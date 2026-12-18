import {mountGatewaySelector} from './selector.js?v=20261218-2';

// The existing authenticated panel supplies a session-scoped RPC function.
// No token, secret, paid transport or direct database access in the component.
export function mountOrqGatewayDemo(root,{request}) {
  if(typeof request!=='function')throw Error('INVALID_GATEWAY_HOST');
  return mountGatewaySelector(root,{
    load:async()=>(await request({action:'view'})).state,
    send:async payload=>request(payload)
  });
}
