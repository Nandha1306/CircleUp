/** "1 member", "2 members": the same words on every screen. */
export const memberCount = (count: number) => `${count} ${memberWord(count)}`;

/** The word on its own, for a screen that shows the number separately. */
export const memberWord = (count: number) => count === 1 ? 'member' : 'members';
