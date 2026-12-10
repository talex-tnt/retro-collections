import { useState } from 'react';
import MyItemsList from './MyItemsList';
import NewItem from './NewItem';
import ItemsFilters from './ItemsFilters';
import LinkedItemModal from './LinkedItemModal';
import type { User } from 'firebase/auth/web-extension';

function MySpareItems({
  user,
  isPublicItem,
}: {
  user: User;
  isPublicItem: boolean;
}) {
  const [itemNameClientFilter, setItemNameClientFilter] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [startWithNameFilter, setStartWithNameFilter] = useState('');
  const [nameContainsTokens, setNameContainsTokens] = useState('');

  return (
    <div className="grid grid-cols-1 md:grid-cols-6 gap-6">
      <LinkedItemModal userId={user.uid} isPublicItem={isPublicItem} owner />
      {/* Left column: NewItem and future filters */}
      <div className="md:col-span-2 space-y-6">
        <NewItem userId={user.uid} isPublicItem={isPublicItem} />
        <ItemsFilters
          userId={user.uid}
          itemNameClientFilter={itemNameClientFilter}
          onItemNameClientFilterChange={setItemNameClientFilter}
          selectedTags={selectedTags}
          setSelectedTags={setSelectedTags}
          startWithNameFilter={startWithNameFilter}
          onStartWithNameFilterChange={setStartWithNameFilter}
          nameContainsTokens={nameContainsTokens}
          onNameContainsTokensChange={setNameContainsTokens}
        />
      </div>
      {/* Center column: ItemsList */}
      <div className="md:col-span-4">
        <MyItemsList
          user={user}
          itemNameClientFilter={itemNameClientFilter}
          selectedTags={selectedTags}
          isPublicItem={isPublicItem}
          startWithNameFilter={startWithNameFilter}
          nameContainsTokens={nameContainsTokens}
        />
      </div>
    </div>
  );
}

export default MySpareItems;
