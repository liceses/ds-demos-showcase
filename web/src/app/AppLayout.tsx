import { useState } from 'react';
import { Link, Outlet, useNavigate } from 'react-router';
import { Button, Input } from '@/components/ui';
import { useAuth } from '@/features/auth/AuthContext';
import styles from './AppLayout.module.css';

export function AppLayout() {
  const navigate = useNavigate();
  const { me, isLoading, signOut } = useAuth();
  const [term, setTerm] = useState('');

  /**
   * 顶栏搜索是**工具**，不占一级入口（信息架构 D2）：结果页由一次输入产生，
   * 不是一份固定的去处。空输入不跳转——停在当前页，比跳到一个空结果页诚实。
   */
  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const q = term.trim();
    if (q === '') return;
    navigate(`/search?q=${encodeURIComponent(q)}`);
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <span className={styles.brand}>DeepDemos 展示</span>
        <nav className="flex items-center gap-2 text-sm">
          <Link to="/demos" className="text-gray-600 hover:underline dark:text-gray-300">
            作品库
          </Link>
          <Link to="/explore" className="text-gray-600 hover:underline dark:text-gray-300">
            探索
          </Link>
          <Link to="/rankings" className="text-gray-600 hover:underline dark:text-gray-300">
            排行榜
          </Link>
          <form className="flex items-center gap-2" onSubmit={submitSearch} role="search">
            <Input
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="搜索作品、模型、分类"
              maxLength={100}
              aria-label="全站搜索"
            />
            <Button type="submit">搜索</Button>
          </form>
          {me && (
            <Link to="/submit" className="text-gray-600 hover:underline dark:text-gray-300">
              投稿
            </Link>
          )}
          {/* 「我的作品」同样只是入口可见性：真正的判定在 `GET /me/demos`（按作者过滤）。 */}
          {me && (
            <Link to="/me/demos" className="text-gray-600 hover:underline dark:text-gray-300">
              我的作品
            </Link>
          )}
          {/* 会话还没读出来时不渲染任何登录相关按钮：先显示「登录」再换成用户名，
              会让已经登录的人在每次刷新时看到一次闪烁的错误状态。 */}
          {isLoading ? null : me ? (
            <>
              {/* 这只是「入口可见性」的提示，不是权限判定——真正的判定在服务端
                  （`demo.review`）。所以这里用 or 而不是等号：给某个新角色加权限时，
                  最多是入口不显示，不会出现「有权限但被前端挡住」。 */}
              {me.role === 'admin' || me.role === 'moderator' ? (
                <>
                  <Link to="/admin/inbox" className="text-sm underline">
                    管理
                  </Link>
                  <Link to="/admin/reviews" className="text-sm underline">
                    待审
                  </Link>
                  <Link to="/admin/users" className="text-sm underline">
                    账号
                  </Link>
                  <Link to="/admin/audit" className="text-sm underline">
                    审计
                  </Link>
                  <Link to="/admin/classifications" className="text-sm underline">
                    分类
                  </Link>
                  <Link to="/admin/featured" className="text-sm underline">
                    精选
                  </Link>
                  <Link to="/admin/announcements" className="text-sm underline">
                    公告
                  </Link>
                  <Link to="/admin/settings" className="text-sm underline">
                    设置
                  </Link>
                </>
              ) : null}
              {/* 模型导入只有 admin 有 `model.import`。这里同样只是入口可见性，
                  不是权限判定——moderator 点进来会看到「没有导入权限」。 */}
              {me.role === 'admin' ? (
                <Link to="/admin/models" className="text-sm underline">
                  模型
                </Link>
              ) : null}
              <span className="text-gray-500 dark:text-gray-400">
                {me.displayName || me.username}
              </span>
              <Button onClick={() => void signOut().then(() => navigate('/'))}>登出</Button>
            </>
          ) : (
            <Button onClick={() => navigate('/login')}>登录</Button>
          )}
          {import.meta.env.DEV && <Button onClick={() => navigate('/dev-room')}>开发房间</Button>}
        </nav>
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
      {/* 页脚只放一条路：`/about` 在信息架构里的导航位置就是页脚。
          不在这里堆链接——一级入口在顶栏，页脚再列一遍只会让两边都要维护。 */}
      <footer className="mx-auto w-full max-w-6xl px-6 py-6 text-xs text-gray-500 dark:text-gray-400">
        <Link to="/about" className="hover:underline">
          关于本站
        </Link>
      </footer>
    </div>
  );
}
