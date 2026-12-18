import { buttonClasses } from '@usememos/ui';
import { href } from '../lib/api';
import { navigate } from '../lib/router';

export default function NotFound() {
  return (
    <div className="notfound">
      <p className="notfound-code">404</p>
      <h1>没有找到这个页面</h1>
      <p className="muted">链接可能已经失效，或者文档被移动/重命名了。</p>
      <a
        className={buttonClasses({ variant: 'primary' })}
        href={href('')}
        onClick={(event) => {
          event.preventDefault();
          navigate('');
        }}
      >
        回到首页
      </a>
    </div>
  );
}
