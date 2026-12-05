import { query } from '../db.js';

const TZ = 'Africa/Nairobi';
const PAID_STATES = ['deposit_paid', 'paid_in_full'];

// "collected" is money actually received for a booking.
// "pay_day" is the Nairobi calendar day that money counts for.
const BASE = `
  base AS (
    SELECT
      b.*,
      CASE b.payment_status
        WHEN 'paid_in_full' THEN b.total_amount
        WHEN 'deposit_paid' THEN b.deposit_amount
        ELSE 0
      END AS collected,
      (COALESCE(b.paid_at, b.created_at) AT TIME ZONE '${TZ}')::date AS pay_day
    FROM bookings b
  ),
  today AS (
    SELECT
      d,
      date_trunc('week', d::timestamp)::date AS week_start,
      date_trunc('year', d::timestamp)::date AS year_start
    FROM (SELECT (NOW() AT TIME ZONE '${TZ}')::date AS d) t
  )
`;

const SUMMARY_COLUMNS = `
  id, full_name, package_name, shoot_type, total_amount, status, payment_status, location,
  to_char(preferred_date, 'YYYY-MM-DD') AS shoot_date
`;

const labelFor = (row) => {
  if (row.status === 'cancelled') return 'Cancelled';
  switch (row.payment_status) {
    case 'paid_in_full':
      return 'Paid';
    case 'deposit_paid':
      return 'Deposit paid';
    case 'deposit_pending':
      return 'Payment pending';
    default:
      return 'Inquiry';
  }
};

const toSummary = (row) => ({
  id: row.id,
  clientName: row.full_name,
  packageName: row.package_name || row.shoot_type,
  amount: row.total_amount,
  label: labelFor(row),
  paid: PAID_STATES.includes(row.payment_status),
  shootDate: row.shoot_date,
  location: row.location,
});

const Analytics = {
  // Everything the Overview page needs, in one call
  async overview() {
    const [totals, weekly, byPackage, recent, upcoming, media] = await Promise.all([
      query(`
        WITH ${BASE}
        SELECT
          COUNT(*)::int AS total_bookings,
          COUNT(*) FILTER (WHERE collected > 0)::int AS paid_bookings,
          COALESCE(SUM(collected) FILTER (WHERE pay_day = today.d), 0)::int AS earnings_today,
          COUNT(*) FILTER (WHERE collected > 0 AND pay_day = today.d)::int AS paid_today,
          COALESCE(SUM(collected) FILTER (
            WHERE pay_day >= today.week_start AND pay_day < today.week_start + 7
          ), 0)::int AS earnings_week,
          COUNT(*) FILTER (
            WHERE collected > 0 AND pay_day >= today.week_start AND pay_day < today.week_start + 7
          )::int AS paid_week,
          COALESCE(SUM(collected) FILTER (
            WHERE pay_day >= today.year_start AND pay_day < (today.year_start + interval '1 year')::date
          ), 0)::int AS earnings_year,
          COUNT(*) FILTER (
            WHERE collected > 0
              AND pay_day >= today.year_start
              AND pay_day < (today.year_start + interval '1 year')::date
          )::int AS paid_year
        FROM base
        CROSS JOIN today
      `),
      query(`
        WITH ${BASE}
        SELECT
          to_char(g.dt, 'Dy') AS name,
          COALESCE(SUM(base.collected), 0)::int AS earnings
        FROM today
        CROSS JOIN LATERAL generate_series(
          today.week_start::timestamp,
          (today.week_start + 6)::timestamp,
          interval '1 day'
        ) AS g(dt)
        LEFT JOIN base ON base.pay_day = g.dt::date
        GROUP BY g.dt
        ORDER BY g.dt
      `),
      query(`
        WITH ${BASE}
        SELECT COALESCE(NULLIF(package_name, ''), shoot_type) AS name, SUM(collected)::int AS value
        FROM base
        WHERE collected > 0
        GROUP BY 1
        ORDER BY value DESC
        LIMIT 4
      `),
      query(`SELECT ${SUMMARY_COLUMNS} FROM bookings ORDER BY created_at DESC LIMIT 5`),
      query(`
        SELECT ${SUMMARY_COLUMNS}
        FROM bookings
        WHERE status IN ('new', 'confirmed')
          AND preferred_date >= (NOW() AT TIME ZONE '${TZ}')::date
        ORDER BY preferred_date ASC, created_at ASC
        LIMIT 5
      `),
      query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE type = 'Image')::int AS images,
          COUNT(*) FILTER (WHERE type = 'Video')::int AS videos,
          COUNT(*) FILTER (WHERE featured)::int AS featured
        FROM media
      `),
    ]);

    const t = totals.rows[0];
    return {
      earnings: {
        today: t.earnings_today,
        week: t.earnings_week,
        year: t.earnings_year,
        todayPaid: t.paid_today,
        weekPaid: t.paid_week,
        yearPaid: t.paid_year,
      },
      totals: { bookings: t.total_bookings, paid: t.paid_bookings },
      weekly: weekly.rows,
      byPackage: byPackage.rows,
      recentBookings: recent.rows.map(toSummary),
      upcoming: upcoming.rows.map(toSummary),
      media: media.rows[0],
    };
  },

  // Everything the Analytics page needs, in one call
  async analytics() {
    const [metrics, monthly, categories, packages] = await Promise.all([
      query(`
        WITH ${BASE}
        SELECT
          COALESCE(SUM(collected), 0)::int AS revenue,
          COUNT(*) FILTER (WHERE collected > 0)::int AS paid_count,
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE status IN ('new', 'confirmed'))::int AS active_count,
          COUNT(*) FILTER (
            WHERE status <> 'cancelled' AND payment_status IN ('unpaid', 'deposit_pending')
          )::int AS awaiting_payment
        FROM base
      `),
      query(`
        WITH ${BASE},
        months AS (
          SELECT generate_series(
            date_trunc('month', today.d::timestamp) - interval '5 months',
            date_trunc('month', today.d::timestamp),
            interval '1 month'
          ) AS m
          FROM today
        )
        SELECT to_char(months.m, 'Mon') AS month, COALESCE(SUM(base.collected), 0)::int AS revenue
        FROM months
        LEFT JOIN base ON date_trunc('month', base.pay_day::timestamp) = months.m
        GROUP BY months.m
        ORDER BY months.m
      `),
      query(`
        SELECT shoot_type AS name, COUNT(*)::int AS value
        FROM bookings
        GROUP BY shoot_type
        ORDER BY value DESC
      `),
      query(`
        WITH ${BASE}
        SELECT
          COALESCE(NULLIF(package_name, ''), shoot_type) AS name,
          COUNT(*)::int AS bookings,
          COALESCE(SUM(collected), 0)::int AS revenue
        FROM base
        GROUP BY 1
        ORDER BY revenue DESC, bookings DESC
        LIMIT 8
      `),
    ]);

    const m = metrics.rows[0];
    return {
      metrics: {
        revenue: m.revenue,
        averageBookingValue: m.paid_count ? Math.round(m.revenue / m.paid_count) : 0,
        conversion: m.total_count ? Math.round((m.paid_count / m.total_count) * 100) : 0,
        paidCount: m.paid_count,
        totalCount: m.total_count,
        activePipeline: m.active_count,
        awaitingPayment: m.awaiting_payment,
      },
      monthly: monthly.rows,
      categories: categories.rows,
      packages: packages.rows,
    };
  },
};

export default Analytics;