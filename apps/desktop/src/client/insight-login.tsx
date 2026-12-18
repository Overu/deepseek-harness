/** Compose Insight sign-in with the same local native renderer and theme as Desktop Welcome. */
import '@deepseek-ai/dsh-client-ui-theme/src/styles/base.css'
import '@deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css'
import '@insight-ai/desktop-integration/client/login.css'
import './insight-login.css'
import { createRoot } from 'react-dom/client'
import { ICON_SYMBOLS } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LoginPage, type InsightLoginApi } from '@insight-ai/desktop-integration/client/login'
import serviceAgreement from '../../renderer/insight-legal/ServiceAgreement.html?raw'
import privacyPolicy from '../../renderer/insight-legal/PrivacyPolicy.html?raw'

declare global { interface Window { insightLogin: InsightLoginApi } }
const container = document.getElementById('root')
if (container === null) throw new Error('Insight login root is missing')

// This window opens before ui-theme installs the workspace icon sprite.
const checkId = 'dsw-icon-check-outline-regular'
const check = new DOMParser().parseFromString(ICON_SYMBOLS[checkId], 'image/svg+xml').documentElement
check.id = checkId

const root = createRoot(container)
root.render(<>
  <div hidden ref={node => node?.replaceChildren(check)} />
  <LoginPage api={window.insightLogin} logoUrl="../lib/insight-login/brand-mark.svg"
    legalDocuments={{ service: serviceAgreement, privacy: privacyPolicy }} />
</>)
window.addEventListener('pagehide', () => { root.unmount() }, { once: true })
