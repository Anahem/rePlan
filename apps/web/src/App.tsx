import { Route, Routes } from 'react-router';
import { AuthGate } from './components/AuthGate';
import { Layout } from './Layout';
import { Devices } from './pages/Devices';
import { LibraryItemPage } from './pages/library/LibraryItemPage';
import { LibraryList } from './pages/library/LibraryList';
import { More } from './pages/More';
import { Placeholder } from './pages/Placeholder';
import { Today } from './pages/Today';

export function App() {
  return (
    <AuthGate>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Today />} />
          <Route path="timeline" element={<Placeholder title="Timeline" milestone="M6" />} />
          <Route path="blocks" element={<Placeholder title="Blocks" milestone="M3" />} />
          <Route path="analysis" element={<Placeholder title="Analysis" milestone="M8" />} />
          <Route path="more" element={<More />} />
          <Route path="more/devices" element={<Devices />} />
          <Route path="more/library" element={<LibraryList />} />
          <Route path="more/library/new" element={<LibraryItemPage />} />
          <Route path="more/library/:id" element={<LibraryItemPage />} />
          <Route path="*" element={<Placeholder title="Not found" />} />
        </Route>
      </Routes>
    </AuthGate>
  );
}
