import { createRoot } from 'react-dom/client';
import { Shell } from '../../packages/browser/Shell';
import { Editor, Audit } from './features/policies/Editor';

createRoot(document.getElementById('root')!).render(<Shell admin pages={{
  ...(import.meta.env.MODE !== 'desktop-local' && { Identity: <Editor domain="identity"/> }),
  Groups: <Editor domain="groups"/>,
  Media: <Editor domain="media"/>,
  Location: <Editor domain="location"/>,
  ...(import.meta.env.MODE !== 'desktop-local' && { Audit: <Audit/> }),
}}/>);
