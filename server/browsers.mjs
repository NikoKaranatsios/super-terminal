import {AgentBrowsers as BrowserProfiles} from '../runtime/browsers.mjs';
import ownerAuth from '../shared/owner-auth.cjs';
import {browserDestination, startBrowserProxy} from './browser-network.mjs';

export class AgentBrowsers extends BrowserProfiles {
  constructor({
    controlPort = Number(process.env.PORT || ownerAuth.ownerPort), blockedPorts = () => [controlPort],
    allowPrivate = process.env.SUPER_TERMINAL_BROWSER_ALLOW_PRIVATE === '1',
    launchOptions = {}, ...options
  } = {}) {
    const authorize = browserDestination({blockedPorts,allowPrivate});
    super({...options,blockedPorts,launchOptions,openNetwork:async () => {
      const proxy = await startBrowserProxy(authorize);
      return {
        close:proxy.close,
        launchOptions:{
          proxy:{server:proxy.url},
          args:[...(launchOptions.args || []), '--proxy-bypass-list=<-loopback>', '--disable-quic',
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
        }
      };
    }});
  }
}
