import { Route } from 'react-router-dom';
import { ROUTE_PATHS } from './paths';
import { DocumentPage } from '../pages/reference/documents/DocumentPage';
import { DocumentsPage } from '../pages/reference/documents/DocumentsPage';
import { LabelPage } from '../pages/reference/labels/LabelPage';
import { LabelsPage } from '../pages/reference/labels/LabelsPage';
import { PublishingV2Page } from '../pages/reference/publishing-v2/PublishingV2Page';
import { SongwriterV2Page } from '../pages/reference/publishing-v2/SongwriterV2Page';
import { SublabelPage } from '../pages/reference/sublabels/SublabelPage';
import { SublabelsPage } from '../pages/reference/sublabels/SublabelsPage';
import { ParticipationsPage } from '../pages/reference/splits/ParticipationsPage';
import { SplitsPage } from '../pages/reference/splits/SplitsPage';
import { SplitImportPage } from '../pages/reference/splits/import/SplitImportPage';
import { BuyoutsPage } from '../pages/reference/buyouts/BuyoutsPage';
import { BuyoutPage } from '../pages/reference/buyouts/BuyoutPage';

/** Правила: splits, participations, labels, publishing, documents. */
export const rulesRoutes = [
  <Route key="splits" path={ROUTE_PATHS.splits} element={<SplitsPage />} />,
  <Route key="split-import" path={ROUTE_PATHS.splitImport} element={<SplitImportPage />} />,
  <Route key="participations" path={ROUTE_PATHS.participations} element={<ParticipationsPage />} />,
  <Route key="buyouts" path={ROUTE_PATHS.buyouts} element={<BuyoutsPage />} />,
  <Route key="buyout" path={ROUTE_PATHS.buyout} element={<BuyoutPage />} />,
  <Route key="labels" path={ROUTE_PATHS.labels} element={<LabelsPage />} />,
  <Route key="label" path={ROUTE_PATHS.label} element={<LabelPage />} />,
  <Route key="sublabels" path={ROUTE_PATHS.sublabels} element={<SublabelsPage />} />,
  <Route key="sublabel" path={ROUTE_PATHS.sublabel} element={<SublabelPage />} />,
  <Route key="publishing-v2" path={ROUTE_PATHS.publishingV2} element={<PublishingV2Page />} />,
  <Route key="publishing-v2-songwriter" path={ROUTE_PATHS.publishingV2Songwriter} element={<SongwriterV2Page />} />,
  <Route key="documents" path={ROUTE_PATHS.documents} element={<DocumentsPage />} />,
  <Route key="document" path={ROUTE_PATHS.document} element={<DocumentPage />} />,
];
