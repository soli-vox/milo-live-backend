import { RollerDb, UserRecord } from '../db';
import { RoomStore } from '../roomStore';

export function buildMePayload(
  db: RollerDb,
  store: RoomStore,
  user: UserRecord,
) {
  const summary = store.getOnlineRoomByUserId(user.id);
  const friendData = db.getFriendSummary(user.id);
  const onlineFriends = friendData.friends
    .map((f) => ({
      user: f,
      room: store.getOnlineRoomByUserId(f.id),
    }))
    .filter((entry) => entry.room !== null);

  const onlineFollowers = friendData.followers
    .map((f) => ({
      user: f,
      room: store.getOnlineRoomByUserId(f.id),
    }))
    .filter((entry) => entry.room !== null);

  return {
    user,
    currentRoom: summary,
    friends: friendData.friends,
    followers: friendData.followers,
    friendIds: friendData.friendIds,
    counts: {
      friends: friendData.friendCount,
      following: friendData.followingCount,
      followers: friendData.followersCount,
    },
    onlineFriends,
    onlineFollowers,
    ledger: db.getLedger(user.id, 15),
    gameHistory: db.getGameHistory(user.id, 100),
    allGameHistory: db.getAllGameHistory(50),
    moments: db.getUserMoments(user.id, 20),
    unreadDmCount: db.dm.getTotalUnreadCount(user.id),
  };
}
