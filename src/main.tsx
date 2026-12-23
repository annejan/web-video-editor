import { createRoot } from 'react-dom/client';
import { missingFeatures } from './ui/components/support';
import { StartFailed, Unsupported } from './ui/components/Unsupported';
import './ui/theme.css';

const root = createRoot(document.getElementById('root')!);
const missing = missingFeatures();

if (missing.length > 0) {
  root.render(<Unsupported missing={missing} />);
} else {
  // Loaded only now: an old browser would already fail on importing the rest.
  import('./ui/start')
    .then(({ start }) => start(root))
    .catch((error: unknown) => {
      console.error('The editor could not start', error);
      root.render(<StartFailed error={error} />);
    });
}
