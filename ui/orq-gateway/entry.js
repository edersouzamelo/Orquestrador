import {createBrowserDemoService} from './demo-runtime.js?v=20261218-1';
import {mountGatewaySelector} from './selector.js?v=20261218-1';

export function mountOrqGatewayDemo(root) {
  const service=createBrowserDemoService();
  return mountGatewaySelector(root,{
    load:async()=>service.view(),
    send:async payload=>({result:await service.action(payload),state:service.view()})
  });
}
