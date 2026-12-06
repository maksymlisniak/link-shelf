import ServerStatus from "./ServerStatus";

const Footer = () => (
  <footer className="footer flex flex-row flex-nowrap items-center justify-between gap-4 bg-neutral p-4 text-neutral-content">
    <p>Link Shelf © {new Date().getFullYear()}</p>
    <ServerStatus />
    Test
  </footer>
);

export default Footer;
