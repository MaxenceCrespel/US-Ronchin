import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** One tier of a badge reached by a player — an evolving badge at its third tier has three
 * rows (tiers 0, 1 and 2), each dated when it was reached, which is what lets a season's
 * account level count only what was earned during that season. */
@Entity('user_badges')
@Index(['userId', 'badgeKey', 'season', 'tier'], { unique: true })
export class UserBadge {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'badge_key' })
  badgeKey: string;

  /** '' for a career badge, the season label ("2026-2027") for a season one — never null, so
   * the unique index above also holds for career rows. */
  @Column({ default: '' })
  season: string;

  /** Index into the badge's tiers (0 for a one-off badge). */
  @Column({ type: 'int', default: 0 })
  tier: number;

  /** Granted by an admin (BadgesService.grantManually) — the automatic re-evaluation never
   * revokes these, whatever the history now says. */
  @Column({ default: false })
  manual: boolean;

  /** When the tier was reached in the player's history (the match or session that did it),
   * not when the row was written. */
  @Column({ name: 'earned_at', type: 'timestamp', default: () => 'now()' })
  earnedAt: Date;
}
