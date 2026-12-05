// The Inter font is bundled with the app (no call to Google Fonts).
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@integrata/ui/styles.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { setProduct } from '@integrata/ui';
import { SessionProvider } from './lib/session';
import { Shell } from './Shell';
import { Overview } from './pages/Overview';
import { Vouchers, VoucherDetail } from './pages/Vouchers';
import { BalanceSheet, DayBook, IncomeStatement, LedgerReport, TrialBalance } from './pages/Reports';
import { Partners } from './pages/Partners';
import { SignedOut } from './pages/SignedOut';

setProduct('ledger');

function App() {
  if (window.location.pathname === '/signed-out') return <SignedOut />;
  return (
    <SessionProvider signedOut={<SignedOut />}>
      <Shell>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/vouchers" element={<Vouchers />} />
          <Route path="/vouchers/:id" element={<VoucherDetail />} />
          <Route path="/reports/trial-balance" element={<TrialBalance />} />
          <Route path="/reports/income-statement" element={<IncomeStatement />} />
          <Route path="/reports/balance-sheet" element={<BalanceSheet />} />
          <Route path="/reports/ledger" element={<LedgerReport />} />
          <Route path="/reports/day-book" element={<DayBook />} />
          <Route path="/business-partners" element={<Partners />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Shell>
    </SessionProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><BrowserRouter><App /></BrowserRouter></React.StrictMode>);
