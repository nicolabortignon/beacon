import '@react-spectrum/s2/page.css';
import './styles/fonts.css';
import './styles/global.css';
import {QueryClient} from '@tanstack/react-query';
import {RouterProvider} from '@tanstack/react-router';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {createAppRouter} from './router';

const queryClient = new QueryClient();
const router = createAppRouter({queryClient});

const container = document.getElementById('root');
if (!container) throw new Error('Beacon: missing #root element in index.html');

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
);
