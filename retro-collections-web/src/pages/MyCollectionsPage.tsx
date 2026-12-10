import {
  Routes,
  Route,
  useNavigate,
  useLocation,
  Navigate,
} from 'react-router-dom';
import MySpareItems from '../components/MySpareItems';
import MyCollections from '../components/MyCollections';
import { useCurrentUser } from '../utils/hooks';
import MyCollectionItems from '../components/MyCollectionItems';
import { useGetUserCollectionsQuery } from '../api/firestore/firestoreApi';
import MyItemsBreadcrumb from '../components/MyItemsBreadcrumb';

function MyCollectionsPage() {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const location = useLocation();

  const isPrivate = location.pathname.includes('/private');
  const visibility: 'public' | 'private' = isPrivate ? 'private' : 'public';

  const { data: collectionsData } = useGetUserCollectionsQuery(
    { userId: user?.uid || '', isPublicCollection: visibility === 'public' },
    { skip: !user?.uid }
  );

  const tab = location.pathname.includes('/collections')
    ? 'collections'
    : 'spare';
  const pathSegments = location.pathname.split('/');
  const isDeepView =
    pathSegments.length > 4 && pathSegments[3] === 'collections';
  const currentCollectionId = isDeepView ? pathSegments[4] : null;

  const handleVisibilityChange = (newVis: 'public' | 'private') => {
    const targetSubPath = currentCollectionId ? 'collections' : tab;
    navigate(`/my-collections/${newVis}/${targetSubPath}`);
  };
  // While the sign-in is restored (e.g. on reload or from a shared link),
  // wait instead of redirecting to the home page.
  if (!user) return null;
  return (
    <div>
      <MyItemsBreadcrumb
        visibility={visibility}
        tab={tab}
        currentCollectionId={currentCollectionId}
        collections={collectionsData?.collections || []}
        onVisibilityChange={handleVisibilityChange}
        onNavigate={navigate}
      />

      <Routes>
        <Route
          path="/:visibility/spare"
          element={
            <MySpareItems user={user} isPublicItem={visibility === 'public'} />
          }
        />
        <Route
          path="/:visibility/collections"
          element={
            <MyCollections
              user={user}
              isPublicCollection={visibility === 'public'}
            />
          }
        />
        <Route
          path="/:visibility/collections/:collectionId"
          element={
            <MyCollectionItems
              user={user}
              isPublicCollection={visibility === 'public'}
            />
          }
        />
        <Route
          path="*"
          element={<Navigate to="/my-collections/public/collections" replace />}
        />
      </Routes>
    </div>
  );
}

export default MyCollectionsPage;
