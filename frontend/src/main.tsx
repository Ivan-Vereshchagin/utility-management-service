import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import './index.css'
import App from './App.tsx'
import { restoreSession } from './auth/session'
import LoginPage from './pages/LoginPage.tsx'
import PropertyAccessPage from './pages/PropertyAccessPage.tsx'
import PropertyPage from './pages/PropertyPage.tsx'
import PropertyStatisticsPage from './pages/PropertyStatisticsPage.tsx'
import PropertiesPage from './pages/PropertiesPage.tsx'
import RegisterPage from './pages/RegisterPage.tsx'
import ReceiptImportPage from './pages/ReceiptImportPage.tsx'

async function start() {
  await restoreSession()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<App />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/properties" element={<PropertiesPage />} />
          <Route path="/properties/:propertyId" element={<PropertyPage />} />
          <Route path="/properties/:propertyId/statistics" element={<PropertyStatisticsPage />} />
          <Route path="/properties/:propertyId/access" element={<PropertyAccessPage />} />
          <Route path="/properties/:propertyId/receipts" element={<ReceiptImportPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="*" element={<p>Страница не найдена</p>} />
        </Routes>
      </BrowserRouter>
    </StrictMode>,
  )
}

void start()
