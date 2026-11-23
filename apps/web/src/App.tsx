import { Route, Routes } from 'react-router';
import { Layout } from './Layout';
import { Placeholder } from './pages/Placeholder';
import { Today } from './pages/Today';

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Today />} />
        <Route path="timeline" element={<Placeholder title="Timeline" milestone="M6" />} />
        <Route path="blocks" element={<Placeholder title="Blocks" milestone="M3" />} />
        <Route path="analysis" element={<Placeholder title="Analysis" milestone="M8" />} />
        <Route path="more" element={<Placeholder title="More" milestone="M2" />} />
        <Route path="*" element={<Placeholder title="Not found" />} />
      </Route>
    </Routes>
  );
}
