import '@react-spectrum/s2/page.css';
import './styles/fonts.css';
import './styles/global.css';
import {Heading, Provider} from '@react-spectrum/s2';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

const container = document.getElementById('root');
if (!container) throw new Error('Beacon: missing #root element in index.html');

createRoot(container).render(
  <StrictMode>
    <Provider background="base">
      <Heading level={1}>Beacon</Heading>
    </Provider>
  </StrictMode>
);
